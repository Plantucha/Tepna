# tepna-capture — tests/test_timeline.py
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""Per-stream capture timeline + per-device signal trace.

The strip's whole value is that it distinguishes WHY there is no data. So the tests weigh heaviest on
the states that accuse the box of a fault — `wedged` most of all, because a red bar says "your adapter
died" and both of its false-positive modes were found on real data before they were fixed.
"""

import datetime as dt
import datetime as _dt

import pytest

import timeline
from tests._srcscan import split_segment


def _ts(h, m, s=0):
    return dt.datetime(2026, 7, 25, h, m, s).timestamp()


def _f(name, stream, rows):
    return {"file": name, "stream": stream, "rows": rows, "bytes": rows * 20, "mtime": 0, "session": 0}


# ── stream intervals come from ROWS, not mtime ────────────────────────────────────────────────
def test_interval_duration_is_rows_over_rate_not_mtime():
    """mtime is when the last flush landed — for a killed or still-open session that is not where the
    data ends. Rows are the data."""
    files = [_f("Polar_H10_02849638_20260725223000_ECG.txt", "ECG", 130 * 600)]
    iv = timeline.stream_intervals(files, "02849638", "ECG", 130)
    assert len(iv) == 1
    assert round(iv[0][1] - iv[0][0]) == 600, "130 Hz x 78000 rows = 600 s"


def test_a_file_for_another_device_is_ignored():
    files = [
        _f("Polar_H10_02849638_20260725223000_ECG.txt", "ECG", 1300),
        _f("Polar_VeritySense_0C301E3F_20260725223000_ECG.txt", "ECG", 1300),
    ]
    assert len(timeline.stream_intervals(files, "02849638", "ECG", 130)) == 1


def test_a_header_only_file_contributes_nothing():
    assert (
        timeline.stream_intervals([_f("Polar_H10_02849638_20260725223000_ECG.txt", "ECG", 0)], "02849638", "ECG", 130)
        == []
    )


# ── bucketing ─────────────────────────────────────────────────────────────────────────────────
def test_full_coverage_is_captured_and_no_coverage_is_idle():
    t0, t1 = _ts(22, 0), _ts(23, 0)
    assert timeline.bucket_stream([(t0, t1)], t0, t1, 10) == ["captured"] * 10
    assert timeline.bucket_stream([], t0, t1, 10) == ["idle"] * 10


def test_partial_coverage_reads_degraded_not_captured():
    t0, t1 = _ts(22, 0), _ts(23, 0)
    mid = t0 + (t1 - t0) * 0.2  # covers 20 % of a single bucket
    st = timeline.bucket_stream([(t0, mid)], t0, t1, 5)
    assert st[0] == "captured" and st[1] == "idle"
    st2 = timeline.bucket_stream([(t0, t0 + (t1 - t0) * 0.1)], t0, t1, 5)
    assert st2[0] == "degraded", "half a bucket is not a clean capture"


# ── the two wedge false positives, both found on real data ────────────────────────────────────
def test_a_device_that_never_connects_cannot_vote_a_wedge():
    """THE first false positive. The COOSPO is an optional backup that was never present, so it cast a
    permanent `disconnected` vote — and any bucket where a real sensor was still bonding then read as
    'every device down = adapter wedge'. It painted the first ~20 min of 2026-07-25 red."""
    t0, t1 = _ts(22, 0), _ts(23, 0)
    link = {
        "AA": [(t0 + i * 60, 1, -60.0) for i in range(60)],  # a real sensor, up throughout
        "BB": [(t0 + i * 60, 0, None) for i in range(60)],  # never present
    }
    assert not any(timeline.wedge_buckets(link, t0, t1, 20))


def test_no_wedge_before_the_first_successful_connection():
    """THE second false positive. Before anything connects every device is naturally down — that is the
    daemon scanning and bonding, not a fault. You cannot lose an adapter you never had."""
    t0, t1 = _ts(22, 0), _ts(23, 0)
    half = t0 + (t1 - t0) / 2
    link = {  # both devices down for the first half, then both up
        "AA": [(t0 + i * 60, 1 if t0 + i * 60 >= half else 0, -60.0) for i in range(60)],
        "BB": [(t0 + i * 60, 1 if t0 + i * 60 >= half else 0, -70.0) for i in range(60)],
    }
    w = timeline.wedge_buckets(link, t0, t1, 20)
    assert not any(w[:10]), "the pre-connection stretch is startup, not a wedge"


def test_a_real_simultaneous_dropout_IS_a_wedge():
    """The detector must still fire — two devices that were both working going down together is the
    adapter, and that is the one fault the box itself caused."""
    t0, t1 = _ts(22, 0), _ts(23, 0)

    def conn(t):
        return 0 if _ts(22, 30) <= t < _ts(22, 40) else 1

    link = {
        "AA": [(t0 + i * 60, conn(t0 + i * 60), -60.0) for i in range(60)],
        "BB": [(t0 + i * 60, conn(t0 + i * 60), -70.0) for i in range(60)],
    }
    assert any(timeline.wedge_buckets(link, t0, t1, 20)), "a genuine joint dropout must still show"


def test_a_single_device_can_never_prove_a_wedge():
    """With one sensor there is no way to separate its own dropout from an adapter fault, and guessing
    would pick the more alarming of the two."""
    t0, t1 = _ts(22, 0), _ts(23, 0)
    link = {"AA": [(t0 + i * 60, 0, None) for i in range(60)]}
    assert not any(timeline.wedge_buckets(link, t0, t1, 20))


# ── layering: bytes on disk outrank the link poll ─────────────────────────────────────────────
def test_link_state_never_overrides_a_bucket_that_actually_wrote():
    states = ["captured", "degraded", "idle", "idle"]
    out = timeline.apply_link_states(states, [0, 0, 0, None], [False, False, False, True])
    assert out[0] == "captured" and out[1] == "degraded", "written bytes outrank a 34 s poll"
    assert out[2] == "nosignal"
    assert out[3] == "wedged"


def test_idle_stays_idle_when_the_link_was_simply_not_sampled():
    """No sample is not the same as disconnected — nothing was recording, and that is not a loss."""
    assert timeline.apply_link_states(["idle"], [None], [False]) == ["idle"]


# ── the signal trace ──────────────────────────────────────────────────────────────────────────
def test_rssi_bucket_is_a_median_and_gaps_stay_none():
    t0, t1 = _ts(22, 0), _ts(22, 10)
    s = [(t0 + 1, 1, -60.0), (t0 + 2, 1, -80.0), (t0 + 3, 1, -70.0)]
    conn, rssi = timeline.bucket_link(s, t0, t1, 10)
    assert rssi[0] == -70.0, "median, so one spike does not move the trace"
    assert rssi[5] is None and conn[5] is None, "an unsampled bucket must not carry a value forward"


def test_link_samples_are_keyed_on_address_when_present(tmp_path):
    """A rename split one sensor across two keys on 2026-07-25; the MAC cannot be edited."""
    p = tmp_path / "Tepna_20260725220000_LINK.csv"
    p.write_text(
        "Phone timestamp;device;connected;rssi_dbm;battery_pct;frames_dropped;"
        "frames_duplicated;link_epoch;address\n"
        "2026-07-25T22:00:01.000;Polar Verity Sense;1;-61;94;;;3;AA:BB:CC:DD:E0:15\n"
        "2026-07-25T22:00:35.000;Polar Sense 0C301E3F;1;-63;94;;;3;AA:BB:CC:DD:E0:15\n"
    )
    got = timeline.read_link_samples(str(tmp_path))
    assert list(got) == ["AA:BB:CC:DD:E0:15"], "two names, one device"
    assert len(got["AA:BB:CC:DD:E0:15"]) == 2


def test_a_pre_address_sidecar_still_parses_by_name(tmp_path):
    """Historical nights have no address column — they must not silently yield nothing."""
    p = tmp_path / "Tepna_20260720220000_LINK.csv"
    p.write_text(
        "Phone timestamp;device;connected;rssi_dbm;battery_pct;frames_dropped;"
        "frames_duplicated;link_epoch\n"
        "2026-07-20T22:00:01.000;Polar H10;1;-55;80;;;2\n"
    )
    got = timeline.read_link_samples(str(tmp_path))
    assert got and list(got) == ["Polar H10"]


def test_build_on_an_empty_night_is_not_an_error(tmp_path):
    out = timeline.build(str(tmp_path), [{"name": "X", "device_id": "1", "address": "AA", "streams": ["ecg"]}])
    assert out["buckets"] == 0 and out["devices"] == []


# ══ ADVERSARIAL PASS 2026-07-26 ═══════════════════════════════════════════════════════════════
# Four findings, each reproduced against real box conditions before being fixed. The bug class hunted
# here is the one that survives review: output that is WRONG but PLAUSIBLE. A strip that says a
# sensor recorded nothing, or blames the adapter, is believed — nobody cross-checks it against the
# files, which is the entire reason the strip exists.


# ── F1 · device_id matched as a bare substring ────────────────────────────────────────────────
def test_a_device_id_that_is_a_substring_of_another_does_not_steal_its_files():
    """`device_id in filename` is a substring test, so a shorter id inside a longer one claims the
    other device's data. Polar ids are zero-padded serials, which is exactly how you get one id
    contained in another."""
    files = [
        _f("Polar_H10_02849638_20260725223000_ECG.txt", "ECG", 130 * 600),
        _f("Polar_H10_2849638_20260725223000_ECG.txt", "ECG", 130 * 600),
    ]
    assert len(timeline.stream_intervals(files, "2849638", "ECG", 130)) == 1, (
        "'2849638' must not also match the device whose id is '02849638'"
    )
    assert len(timeline.stream_intervals(files, "02849638", "ECG", 130)) == 1


def test_the_device_id_is_read_as_a_field_not_found_anywhere_in_the_name():
    """The id is the token before the 14-digit stamp. A vendor or model containing the id's text
    must not create a match — and vendor/model may themselves contain underscores."""
    files = [_f("Polar_VeritySense_AC0C301E_20260725223000_PPG.txt", "PPG", 55 * 600)]
    assert timeline.stream_intervals(files, "AC0C301E", "PPG", 55), "its own id must match"
    assert not timeline.stream_intervals(files, "VeritySense", "PPG", 55), "a model name is not a device id"
    assert not timeline.stream_intervals(files, "0C301E3F", "PPG", 55), (
        "a DIFFERENT id must not match, even one that overlaps textually"
    )


# ── F2 · coverage over 100 % ──────────────────────────────────────────────────────────────────
def test_overlapping_sessions_cannot_report_more_than_100_percent_coverage():
    """`covered` summed interval lengths without merging them. Sessions overlap whenever rows/fs
    over-estimates a session's duration — which happens as soon as the configured rate is below the
    rate the device actually ran at. '104.8% captured' is not a number anyone can act on."""
    t0 = _ts(22, 0)
    hour = 3600.0
    iv = [(t0, t0 + hour * 1.1), (t0 + hour, t0 + hour * 2.1)]
    covered = timeline.covered_seconds(iv)
    span = (t0 + hour * 2.1) - t0
    assert covered <= span, f"covered {covered:.0f}s exceeds the {span:.0f}s span it sits in"
    assert round(100 * covered / span, 1) <= 100.0


def test_covered_seconds_still_counts_disjoint_sessions_in_full():
    """Merging overlaps must not quietly swallow real, separate capture."""
    t0 = _ts(22, 0)
    assert timeline.covered_seconds([(t0, t0 + 600), (t0 + 1200, t0 + 1800)]) == 1200


# ── F3 · the third wedge false positive ───────────────────────────────────────────────────────
def test_taking_every_sensor_off_at_the_end_of_the_night_is_not_an_adapter_fault():
    """THE third false positive, and the one that would fire on essentially every night. When the
    night ends you take the strap off and dock the armband; both links drop within a bucket or two of
    each other, and 'every device down at once' is the adapter's signature. It is not — it is you
    going about your morning. The leading edge already had this guard ('you cannot lose an adapter
    you never had'); the trailing edge needs the mirror of it."""
    t0, t1 = _ts(22, 0), _ts(23, 0)
    off = _ts(22, 50)
    link = {
        "AA": [(t0 + i * 60, 1 if t0 + i * 60 < off else 0, -60.0) for i in range(60)],
        "BB": [(t0 + i * 60, 1 if t0 + i * 60 < off else 0, -70.0) for i in range(60)],
    }
    assert not any(timeline.wedge_buckets(link, t0, t1, 12)), (
        "a dropout the devices never come back from is the night ending, not a wedge"
    )


def test_a_dropout_the_devices_RECOVER_from_is_still_a_wedge():
    """The trailing guard must not disarm the detector. An adapter that died and came back is the
    real thing, and it is the case that actually cost 110 minutes on 2026-07-23."""
    t0, t1 = _ts(22, 0), _ts(23, 0)

    def conn(t):
        return 0 if _ts(22, 20) <= t < _ts(22, 35) else 1

    link = {
        "AA": [(t0 + i * 60, conn(t0 + i * 60), -60.0) for i in range(60)],
        "BB": [(t0 + i * 60, conn(t0 + i * 60), -70.0) for i in range(60)],
    }
    assert any(timeline.wedge_buckets(link, t0, t1, 12)), (
        "a joint dropout followed by recovery is exactly what a wedge looks like"
    )


# ── F4 · a sample just before the window ──────────────────────────────────────────────────────
def test_a_link_sample_before_the_window_is_not_folded_into_bucket_zero():
    """`int((ts-t0)/width)` truncates toward zero, so a sample up to one bucket BEFORE t0 yields
    index 0 and passes the `0 <= i` guard. A stale disconnected sample then paints the first bucket
    nosignal."""
    t0, t1 = _ts(22, 0), _ts(23, 0)
    conn, rssi = timeline.bucket_link([(t0 - 1.0, 0, -99.0)], t0, t1, 60)
    assert conn[0] is None and rssi[0] is None, "a sample outside [t0,t1) must not be bucketed"


def test_a_sample_exactly_at_t0_still_lands_in_bucket_zero():
    """The boundary must stay inclusive at the start — fixing the underflow must not drop real data."""
    t0, t1 = _ts(22, 0), _ts(23, 0)
    conn, _ = timeline.bucket_link([(t0, 1, -55.0)], t0, t1, 60)
    assert conn[0] == 1


# ══ LINK IDENTITY — the sidecar half of the same split (2026-07-26) ═══════════════════════════
# The signal trace covered one hour of an eleven-hour night and nobody could tell, because a short
# flat trace looks like a quiet night rather than a missing one.
#
# The LINK sidecar gained an `address` column mid-corpus (#413, deployed 08:44), so one night's file
# is half name-keyed and half address-keyed: 1238 name rows and 158 address rows for the same H10.
# build() asked `link.get(addr) or link.get(name)` — `or`, so the first non-empty bucket WON and the
# other 87 % was discarded. Whichever key you look up, you lose the rest.


def _link_csv(tmp_path, rows, with_address=True):
    p = tmp_path / f"Tepna_2026072600000{len(list(tmp_path.iterdir()))}_LINK.csv"
    head = "Phone timestamp;device;connected;rssi_dbm;battery_pct;frames_dropped;frames_duplicated;link_epoch" + (
        ";address\n" if with_address else "\n"
    )
    p.write_text(head + "".join(rows))
    return p


def test_a_name_keyed_row_folds_onto_the_address_when_the_night_shows_the_mapping(tmp_path):
    """Rows written after the address column arrived carry BOTH name and address, which is enough to
    place the earlier name-only rows on the same device — no config, no guessing."""
    _link_csv(tmp_path, ["2026-07-26T01:00:00.000;Polar H10 02849638;1;-70;80;;;1\n"], with_address=False)
    _link_csv(tmp_path, ["2026-07-26T09:00:00.000;Polar H10 02849638;1;-72;80;;;1;AA:BB:CC:DD:E0:1A\n"])
    got = timeline.read_link_samples(str(tmp_path))
    assert list(got) == ["AA:BB:CC:DD:E0:1A"], f"expected one device, got {list(got)}"
    assert len(got["AA:BB:CC:DD:E0:1A"]) == 2, "the pre-address row must fold onto the address"


def test_an_unmappable_name_is_left_under_its_name_and_not_guessed_at(tmp_path):
    """If the night never shows that name beside an address, inventing a mapping would be fabrication.
    It stays addressable by name so an explicit alias can still claim it."""
    _link_csv(tmp_path, ["2026-07-26T01:00:00.000;Polar Sense 0C301E3F;1;-61;94;;;3\n"], with_address=False)
    got = timeline.read_link_samples(str(tmp_path))
    assert list(got) == ["Polar Sense 0C301E3F"]


def test_merge_link_samples_takes_every_key_not_the_first_that_answers(tmp_path):
    """THE bug: `or` picked one bucket. A device's history can be spread over its address, its current
    name and the name it had before a rename — all of it is the same radio."""
    link = {
        "AA:BB:CC:DD:E0:15": [(200.0, 1, -60.0)],
        "Polar Verity Sense": [(300.0, 1, -61.0)],
        "Polar Sense 0C301E3F": [(100.0, 1, -62.0)],
    }
    got = timeline.merge_link_samples(link, ["AA:BB:CC:DD:E0:15", "Polar Verity Sense", "Polar Sense 0C301E3F"])
    assert [t for t, _, _ in got] == [100.0, 200.0, 300.0], "merged AND time-ordered"


def test_merge_link_samples_ignores_blanks_and_repeats_a_key_once(tmp_path):
    link = {"AA": [(1.0, 1, -50.0)]}
    assert len(timeline.merge_link_samples(link, ["AA", "AA", None, "", "missing"])) == 1


def test_build_gathers_a_renamed_device_via_its_name_alias(tmp_path):
    """End to end, on the shape the box actually has: pre-rename name rows, plus address rows written
    after both the rename and the address column landed."""
    _link_csv(
        tmp_path,
        [f"2026-07-26T0{h}:00:00.000;Polar Sense 0C301E3F;1;-6{h};94;;;3\n" for h in range(1, 6)],
        with_address=False,
    )
    _link_csv(tmp_path, ["2026-07-26T09:00:00.000;Polar Verity Sense;1;-60;94;;;3;AA:BB:CC:DD:E0:15\n"])
    out = timeline.build(
        str(tmp_path),
        [
            {
                "name": "Polar Verity Sense",
                "device_id": "0C301E3F",
                "name_aliases": ["Polar Sense 0C301E3F"],
                "address": "AA:BB:CC:DD:E0:15",
                "streams": [],
            }
        ],
        buckets=12,
    )
    pts = [r for r in out["devices"][0]["rssi"] if r is not None]
    assert len(pts) >= 5, f"the pre-rename hours must appear in the trace, got {len(pts)} points"


def test_build_without_an_alias_still_gets_the_address_and_current_name(tmp_path):
    """The common case needs no configuration at all — that is what the auto-fold is for."""
    _link_csv(tmp_path, ["2026-07-26T01:00:00.000;Polar H10 02849638;1;-70;80;;;1\n"], with_address=False)
    _link_csv(tmp_path, ["2026-07-26T09:00:00.000;Polar H10 02849638;1;-72;80;;;1;AA:BB:CC:DD:E0:1A\n"])
    out = timeline.build(
        str(tmp_path),
        [{"name": "Polar H10 02849638", "device_id": "02849638", "address": "AA:BB:CC:DD:E0:1A", "streams": []}],
        buckets=12,
    )
    pts = [r for r in out["devices"][0]["rssi"] if r is not None]
    assert len(pts) == 2, f"both halves of the night must show, got {len(pts)}"


def test_the_final_sample_sits_on_t1_and_must_still_be_counted():
    """build() derives t1 from the samples, so the newest reading is ALWAYS exactly on the boundary.
    Excluding it drops the current RSSI from every live card."""
    t0, t1 = _ts(22, 0), _ts(23, 0)
    conn, rssi = timeline.bucket_link([(t0, 1, -55.0), (t1, 1, -80.0)], t0, t1, 10)
    assert conn[0] == 1 and rssi[0] == -55.0
    assert conn[-1] == 1 and rssi[-1] == -80.0, "the sample on t1 belongs in the last bucket"


def test_a_sample_beyond_t1_is_still_rejected():
    """Clamping the boundary must not turn into accepting anything after it."""
    t0, t1 = _ts(22, 0), _ts(23, 0)
    conn, _ = timeline.bucket_link([(t1 + 60, 0, -99.0)], t0, t1, 10)
    assert all(c is None for c in conn)


# ── the card→stream mapping in the monitor ────────────────────────────────────────────────────
def _tl_base_mapper():
    """Apply monitor.html's OWN `base` rewrite chain, extracted from the file.

    Re-typing the chain here would only prove the test agrees with the test; this runs the shipped
    one. JS and Python regex agree on everything it uses (anchors, alternation, groups)."""
    import re as _re

    html = open(__file__.replace("tests/test_timeline.py", "monitor.html"), encoding="utf-8").read()
    # There are two `const base = key…` lines — deviceForStream has its own. Anchor on the one inside
    # tlForStream, or the test silently measures the wrong function.
    body = split_segment(html, "function tlForStream(", 1, where="monitor.html")
    # Read the whole STATEMENT, not one line: the chain is long enough to wrap, and a line-based
    # reader silently drops whatever sits past the newline — which is how this test first passed
    # against a mapping it could not see.
    stmt = body[body.index("const base = key") :]
    stmt = stmt[: stmt.index(";")]
    pairs = _re.findall(r"\.replace\(/(.+?)/\s*,\s*'([^']*)'\)", stmt)
    assert pairs, f"could not read the rewrite chain from: {stmt.strip()}"

    def base(key):
        for pat, repl in pairs:
            key = _re.sub(pat, repl, key)
        return key

    return base


def test_pulse_rate_and_motion_resolve_to_the_file_that_actually_carries_them():
    """`pr` and `motion` are COLUMNS of the O2Ring's SpO2 sidecar — its header is
    `Time,Oxygen Level,Pulse Rate,Motion` — and no _PR or _MOTION file is ever written. Looking up a
    stream that cannot exist left both cards with an empty strip and no percentage, which reads as
    'not captured' for data captured continuously. They share the SpO2 file, so they share its
    intervals exactly."""
    base = _tl_base_mapper()
    assert base("pr") == "spo2"
    assert base("motion_o2") == "spo2"


def test_the_mappings_that_already_worked_are_unchanged():
    base = _tl_base_mapper()
    assert base("o2ppg") == "ppg"  # the finger pleth is the ring's PPG file
    assert base("bpm_h10") == "hr"
    assert base("acc_vs") == "acc"
    assert base("gyro_vs") == "gyro"
    assert base("ecg") == "ecg"
    assert base("spo2") == "spo2"


# ── the night crosses midnight; the folder does not ───────────────────────────────────────────
# night_dir() rolls by SESSION START date, so a night that begins at 22:26 puts its first hours in
# yesterday's folder and the rest in today's. nightqc has pooled the two halves since it was written;
# build() read one directory, so every strip showed the post-midnight half and each device's line
# appeared to start in the middle of the night. Nothing marked the missing hours — they rendered as
# `idle`, which is the colour for "nothing was recording", the one reading that is definitely wrong.
def _sess(d, name, rows=600, fs=1):
    p = d / name
    p.write_text("h\n" + "x\n" * rows)
    return p


def test_build_pools_the_previous_day_when_the_night_crossed_midnight(tmp_path):
    y = tmp_path / "2026-07-25"
    y.mkdir()
    t = tmp_path / "2026-07-26"
    t.mkdir()
    _sess(y, "Polar_H10_02849638_20260725222627_HR.txt", 3600)  # 22:26, yesterday's folder
    _sess(t, "Polar_H10_02849638_20260726000100_HR.txt", 3600)  # 00:01, today's
    out = _build(
        str(t),
        [
            {
                "name": "H10",
                "device_id": "02849638",
                "vendor": "Polar",
                "model": "H10",
                "address": "AA",
                "streams": ["hr"],
            }
        ],
        buckets=48,
    )
    st = out["devices"][0]["streams"]["hr"]
    assert st["covered_sec"] >= 7000, f"both halves must count, got {st['covered_sec']}s"
    # the window itself has to reach back before midnight, or the pooled data has nowhere to draw
    assert out["t0"] < dt.datetime(2026, 7, 26).timestamp(), "the strip must span the pre-midnight hours"


def test_build_does_not_pool_a_previous_day_for_an_ordinary_daytime_folder(tmp_path):
    """The gate matters: an afternoon session must not drag in a whole unrelated day."""
    y = tmp_path / "2026-07-25"
    y.mkdir()
    t = tmp_path / "2026-07-26"
    t.mkdir()
    _sess(y, "Polar_H10_02849638_20260725222627_HR.txt", 3600)
    _sess(t, "Polar_H10_02849638_20260726140000_HR.txt", 600)  # 14:00 — nothing to do with midnight
    out = timeline.build(
        str(t),
        [
            {
                "name": "H10",
                "device_id": "02849638",
                "vendor": "Polar",
                "model": "H10",
                "address": "AA",
                "streams": ["hr"],
            }
        ],
        buckets=24,
    )
    assert out["devices"][0]["streams"]["hr"]["covered_sec"] < 1200, "yesterday must stay out of it"


def test_read_link_samples_accepts_several_directories_and_folds_across_them(tmp_path):
    """The two halves of one night live in two folders, so the mapping learned in one must reach the
    other — that is where the pre-midnight rows are."""
    y = tmp_path / "2026-07-25"
    y.mkdir()
    t = tmp_path / "2026-07-26"
    t.mkdir()
    (y / "Tepna_20260725220000_LINK.csv").write_text(
        "Phone timestamp;device;connected;rssi_dbm;battery_pct;frames_dropped;frames_duplicated;"
        "link_epoch\n2026-07-25T22:30:00.000;Polar H10 02849638;1;-70;80;;;1\n"
    )
    (t / "Tepna_20260726000000_LINK.csv").write_text(
        "Phone timestamp;device;connected;rssi_dbm;battery_pct;frames_dropped;frames_duplicated;"
        "link_epoch;address\n2026-07-26T01:00:00.000;Polar H10 02849638;1;-72;80;;;1;AA:BB:CC:DD:E0:1A\n"
    )
    got = timeline.read_link_samples([str(y), str(t)])
    assert list(got) == ["AA:BB:CC:DD:E0:1A"], f"one device across two folders, got {list(got)}"
    assert len(got["AA:BB:CC:DD:E0:1A"]) == 2


def test_read_link_samples_still_accepts_a_single_directory(tmp_path):
    (tmp_path / "Tepna_20260726000000_LINK.csv").write_text(
        "Phone timestamp;device;connected;rssi_dbm;battery_pct;frames_dropped;frames_duplicated;"
        "link_epoch\n2026-07-26T01:00:00.000;Polar H10;1;-70;80;;;1\n"
    )
    assert list(timeline.read_link_samples(str(tmp_path))) == ["Polar H10"]


# ── the coverage denominator (CAPTURE-HOST-DEEP-AUDIT §A4) ─────────────────────────────────────
# Three independent defects on one expression, all reaching the operator-facing "% captured" badge,
# and wrong in BOTH directions on real corpus: 16.7 % on a flawless night, 196.7 % on a real H10 ACC.
import os as _os

import nightqc as _nightqc
import writers as _writers
import datetime as _wrapdt


# ── THESE FIXTURES DECLARE THEIR FRAME RATHER THAN HAVING IT INFERRED ──────────────────────────────────
#
# They build a file's start from a floating civil stamp and its mtime from `.timestamp()`, so the two are
# already in ONE frame — the reader's — by construction. `nightqc.summarize` otherwise RECOVERS the
# writer's UTC offset from the files (`recover_writer_offset`), and a synthetic file carrying no usable
# clock casts no vote, so the night refuses and publishes no span: a failure the fixture invented rather
# than one the behaviour under test is about.
#
# Declaring it states the premise instead of making the module re-derive it from invented file contents,
# and it is PUBLISHED as `basis: "declared"` so a reader can never mistake it for a measurement. The tests
# that exercise the recovery and the refusal themselves call `nightqc.summarize` / `timeline.build`
# directly and must keep doing so.
def _declared_reader_frame(night):
    """`declared_offset(...)` for the reader's own UTC offset at this night — the frame these fixtures
    build in. Read off a real filename stamp rather than from `time.timezone`, so it is the offset in
    force ON THAT DATE and a fixture dated across a DST boundary stays correct."""
    import nightqc  # this module imports it locally; keep that convention

    for f in nightqc.scan_night(night):
        if f.get("session") is None:
            continue
        stamp = f["file"].split("_")[-2]
        try:
            absolute = _wrapdt.datetime.strptime(stamp, "%Y%m%d%H%M%S").timestamp()
        except ValueError:
            continue  # not a 14-digit stamp — try the next file; a legacy name states no frame
        return nightqc.declared_offset(absolute - f["session"])
    return nightqc.declared_offset(0.0)


def _build(night, devices, buckets=None):
    kw = {} if buckets is None else {"buckets": buckets}
    return timeline.build(night, devices, writer_offset=_declared_reader_frame(night), **kw)


def _capture_file(tmp_path, stamp: str, stream: str, rows: int, fs: float, vendor="Polar", model="H10", did="02849638"):
    """A real capture file, in the layout the box actually writes — including the device-clock column,
    which is what lets the file state its OWN duration instead of borrowing today's configured rate."""
    head = _writers.StreamWriter.HEADERS[stream.lower()]
    ncol = len(head.split(";"))
    ns_at = head.split(";").index("sensor timestamp [ns]")
    step = 1e9 / fs
    start = dt.datetime.strptime(stamp, "%Y%m%d%H%M%S")
    lines = [head]
    for i in range(rows):
        cells = ["0"] * ncol
        cells[0] = (start + dt.timedelta(seconds=i / fs)).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3]
        cells[ns_at] = str(int(i * step))
        lines.append(";".join(cells))
    p = tmp_path / f"{vendor}_{model}_{did}_{stamp}_{stream.upper()}.txt"
    p.write_text("\n".join(lines) + "\n")
    # mtime = the last flush, i.e. the end of the data — what session merging reads.
    end = start.timestamp() + rows / fs
    _os.utime(p, (end, end))
    return p


def _dev(streams, rates=None, did="02849638"):
    d = {"name": "H10", "device_id": did, "address": "AA", "vendor": "Polar", "model": "H10", "streams": streams}
    if rates:
        d["rates"] = rates
    return d


def test_a_flawless_night_is_not_diluted_by_the_link_sidecars_calendar_day(tmp_path):
    """§A4a. The LINK sidecar rolls PER CALENDAR DAY, so a continuously running box always has one
    spanning 00:00→23:59 — and seeding the window with it made that the denominator. Measured on the
    real shape: a zero-loss 4 h night rendered as 16.7 % captured. Line 408's own comment promises the
    opposite ("Against the SESSION span, not the wall-clock night")."""
    _capture_file(tmp_path, "20260710020000", "ecg", 130 * 60, 130)
    _link_csv(
        tmp_path, ["2026-07-10T00:00:05.000;H10;1;-60;80;;;1;AA\n", "2026-07-10T23:59:25.000;H10;1;-60;80;;;1;AA\n"]
    )
    out = _build(str(tmp_path), [_dev(["ecg"])], buckets=12)
    pct = out["devices"][0]["streams"]["ecg"]["coverage_pct"]
    assert pct == 100.0, f"a zero-loss recording must read 100 %, got {pct} %"
    assert round(out["t1"] - out["t0"]) == 60, "the window is the RECORDING, not the sidecar's day"


def test_the_window_includes_the_last_sessions_own_duration(tmp_path):
    """§A4b. `spans` collected file START stamps only, so the window stopped where the last session
    BEGAN while `covered` counted its whole length — the brief's 1 h-then-6 h pair reads 466.7 %."""
    _capture_file(tmp_path, "20260710220000", "ecg", 130 * 3600, 130)  # 22:00, 1 h
    _capture_file(tmp_path, "20260710233000", "ecg", 130 * 21600, 130)  # 23:30, 6 h
    out = timeline.build(str(tmp_path), [_dev(["ecg"])], buckets=12)
    pct = out["devices"][0]["streams"]["ecg"]["coverage_pct"]
    assert pct <= 100.0, f"coverage exceeded 100 % ({pct} %) — the window lost the last session"
    assert round(out["t1"] - out["t0"]) == 27000, "22:00 -> 23:30 + 6 h"
    assert pct == 93.3, "25200 s covered of a 27000 s window"


def _clockless(path, end_after_sec):
    """Blank both clocks of a real capture file, so its rows and the configured rate are all that is left,
    and let its mtime say that the session closed `end_after_sec` after it began."""
    lines = path.read_text().splitlines()
    ns_at = lines[0].split(";").index("sensor timestamp [ns]")
    out = [lines[0]]
    for ln in lines[1:]:
        cells = ln.split(";")
        cells[0] = cells[ns_at] = ""
        out.append(";".join(cells))
    path.write_text("\n".join(out) + "\n")
    start = dt.datetime.strptime(path.name.split("_")[3], "%Y%m%d%H%M%S").timestamp()
    _os.utime(path, (start + end_after_sec, start + end_after_sec))


def test_a_file_placed_by_its_row_count_is_inside_the_window_too(tmp_path):
    """One extent rule for the bar and the window. The bar of a file with no clock is `rows / fs`; the
    window read the two clocks only, so it stopped at the mtime and the coverage passed 100 %."""
    p = _capture_file(tmp_path, "20260710220000", "ecg", 130 * 600, 130)
    _clockless(p, 60)
    out = _build(str(tmp_path), [_dev(["ecg"], rates={"ecg": 130})], buckets=10)
    ecg = out["devices"][0]["streams"]["ecg"]
    assert ecg["covered_sec"] == 600
    assert round(out["t1"] - out["t0"]) == 600, "the window holds the whole bar"
    assert ecg["coverage_pct"] == 100.0
    assert ecg["states"] == ["captured"] * 10
    # The count of files with no length reads the rate of this stream, so a rate that states one counts none.
    assert ecg["coverage_unmeasured"] == 0


def test_the_extent_rule_and_what_it_refuses():
    f = {"rows": 500}
    assert timeline._extent_sec({**f, "span_sec": 7.0, "host_span_sec": 8.0}, 50) == 7.0
    assert timeline._extent_sec({**f, "host_span_sec": 8.0}, 50) == 8.0
    assert timeline._extent_sec(f, 50) == 10.0
    assert timeline._extent_sec(f, 0) is None, "no clock and no rate states no length"
    assert timeline._extent_sec({"rows": 0}, 50) is None, "no rows is no length, not a length of zero"
    # One row has a span of 0.0 on each clock. That is not a length, so the next basis answers.
    assert timeline._extent_sec({**f, "span_sec": 0.0, "host_span_sec": 8.0}, 50) == 8.0
    assert timeline._extent_sec({**f, "span_sec": 0.0, "host_span_sec": 0.0}, 50) == 10.0
    assert timeline._extent_sec({**f, "span_sec": 0.0, "host_span_sec": 0.0}, 0) is None


def test_the_window_and_the_card_read_the_same_bars(tmp_path, monkeypatch):
    """Each stream of each device gets its bars one time. A second call with other arguments is how the
    coverage passed 100 %, so the card must draw the result that set the window."""
    p = _capture_file(tmp_path, "20260710220000", "ecg", 130 * 600, 130)
    _clockless(p, 60)
    calls = []
    real = timeline.stream_intervals

    def counted(files, device_id, tag, fs, offset_sec=0.0):
        calls.append((tuple(sorted(tag)), fs))
        return real(files, device_id, tag, fs, offset_sec=offset_sec)

    monkeypatch.setattr(timeline, "stream_intervals", counted)
    out = _build(str(tmp_path), [_dev(["ecg", "acc"], rates={"ecg": 130, "acc": 50})], buckets=10)
    assert len(calls) == 2 and len({t for t, _fs in calls}) == 2, calls
    assert out["devices"][0]["streams"]["ecg"]["coverage_pct"] == 100.0


def test_two_devices_with_one_stream_name_keep_their_own_bars(tmp_path):
    """The bars belong to a device AND a stream. Keyed on the stream alone, the second device would draw
    the recording of the first."""
    _capture_file(tmp_path, "20260710220000", "ecg", 130 * 60, 130)
    silent = _dev(["ecg"])
    silent["name"], silent["device_id"] = "second strap", "0000000B"
    out = _build(str(tmp_path), [_dev(["ecg"]), silent], buckets=4)
    assert [d["streams"]["ecg"]["covered_sec"] for d in out["devices"]] == [60, 0]


def test_a_night_shorter_than_one_second_is_measured_against_one_second(tmp_path):
    """The window is one second wide at least. So 65 rows at 130 Hz cover half of it."""
    _capture_file(tmp_path, "20260710220000", "ecg", 65, 130)
    out = _build(str(tmp_path), [_dev(["ecg"], rates={"ecg": 130})], buckets=4)
    assert out["t1"] - out["t0"] == 1.0
    assert 49.0 <= out["devices"][0]["streams"]["ecg"]["coverage_pct"] <= 50.0


@pytest.mark.parametrize("streams", [["ecg"], ["ppg"]])
def test_a_file_that_states_no_length_does_not_stretch_the_window(tmp_path, streams):
    """No clock, and no rate that belongs to it: its row count is not a number of seconds. The first case
    is a stream that nobody configured, the second a configured stream without a rate."""
    _capture_file(tmp_path, "20260710220000", "ecg", 130 * 60, 130)
    p = _capture_file(tmp_path, "20260710220000", "ppg", 5000, 55)
    _clockless(p, 30)
    dev = _dev(streams)
    dev["vendor"], dev["model"] = "Nobody", "Unknown"
    out = _build(str(tmp_path), [dev], buckets=4)
    assert round(out["t1"] - out["t0"]) == 60


def test_a_clocked_file_of_a_stream_nobody_configured_still_sets_the_window(tmp_path):
    """The window is the night's, not the configuration's: a stream that left the config still ran."""
    _capture_file(tmp_path, "20260710220000", "ecg", 130 * 60, 130)
    p = _capture_file(tmp_path, "20260710220000", "acc", 50 * 240, 50)
    start = dt.datetime(2026, 7, 10, 22).timestamp()
    _os.utime(p, (start + 30, start + 30))
    out = _build(str(tmp_path), [_dev(["ecg"])], buckets=4)
    assert round(out["t1"] - out["t0"]) == 240
    assert out["devices"][0]["streams"]["ecg"]["coverage_pct"] == 25.0


def test_a_file_without_a_start_does_not_hide_the_length_of_the_next_file(tmp_path):
    """The first file of the session states no start. The second one still sets the end of the window."""
    first = _capture_file(tmp_path, "20260710215900", "ecg", 130, 130)
    p = _capture_file(tmp_path, "20260710220000", "acc", 50 * 240, 50)
    start = dt.datetime(2026, 7, 10, 22).timestamp()
    _os.utime(first, (start - 10, start - 10))
    first.rename(tmp_path / "Polar_H10_02849638_ECG.txt")
    _os.utime(p, (start + 30, start + 30))
    out = _build(str(tmp_path), [_dev(["ecg"])], buckets=4)
    assert round(out["t1"] - out["t0"]) == 250


def test_two_overlapping_files_count_each_bucket_second_once():
    """Two files of one stream that hold the same 40 % of a bucket hold 40 % of it, not 80 %."""
    twice = [(0.0, 4.0), (0.0, 4.0)]
    assert timeline.bucket_stream(twice, 0.0, 10.0, 1) == ["degraded"]
    assert timeline.covered_seconds(twice) == 4.0
    assert timeline.covered_seconds([(0.0, 4.0), (1.0, 2.0)]) == 4.0, "a file inside another does not end it early"
    # Partly overlapping, unsorted, and one inside another: the union is 0-5 of 10.
    assert timeline.bucket_stream([(3.0, 5.0), (0.0, 4.0), (1.0, 2.0)], 0.0, 10.0, 1) == ["degraded"]
    # Disjoint stretches still add: 0-4 and 6-10 are 80 % of the bucket.
    assert timeline.bucket_stream([(6.0, 10.0), (0.0, 4.0)], 0.0, 10.0, 1) == ["captured"]


def test_two_files_that_touch_are_one_stretch():
    """The second file starts at the instant the first one ends. That is one stretch with no gap."""
    assert timeline._merged([(5.0, 9.0), (0.0, 5.0)]) == [(0.0, 9.0)]
    assert timeline._merged([(0.0, 4.0), (5.0, 9.0)]) == [(0.0, 4.0), (5.0, 9.0)]


def test_an_old_night_is_measured_by_its_own_clock_not_todays_configured_rate(tmp_path):
    """§A4c, the mechanism the original filing missed and the verifier measured: `covered_seconds`
    built each interval as `rows / fs` with `fs` = the CURRENTLY configured rate. Rates get
    re-negotiated and corrected, so an older night is measured against a number it never ran at —
    196.7 % on the real 2026-07-16 H10 ACC, 134.6 % on the 2026-07-20 Verity ACC."""
    _capture_file(tmp_path, "20260716220000", "acc", 208 * 100, 208)  # the night ran at 208 Hz
    out = _build(str(tmp_path), [_dev(["acc"], rates={"acc": 104})], buckets=12)
    pct = out["devices"][0]["streams"]["acc"]["coverage_pct"]
    assert pct == 100.0, f"config says 104 Hz, the file says 208 Hz — the FILE is the era-correct one ({pct} %)"


def test_stream_intervals_prefers_the_files_own_span_over_the_configured_rate():
    """The unit under §A4c, isolated: a record that knows its own duration must not be re-derived."""
    f = _f("Polar_H10_02849638_20260716220000_ACC.txt", "ACC", 20800)
    f["span_sec"] = 100.0
    iv = timeline.stream_intervals([f], "02849638", "ACC", 104)  # 20800/104 would say 200 s
    assert round(iv[0][1] - iv[0][0]) == 100


def test_a_file_with_no_device_clock_still_falls_back_to_rows_over_rate():
    """HR/RR/PPI carry no `sensor timestamp [ns]`, so `span_sec` is None — 'unknown', never zero.
    Dropping those intervals would render a whole worn night as idle."""
    f = _f("Polar_H10_02849638_20260716220000_HR.txt", "HR", 600)
    f["span_sec"] = None
    iv = timeline.stream_intervals([f], "02849638", "HR", 1)
    assert round(iv[0][1] - iv[0][0]) == 600


def test_a_night_that_recorded_nothing_still_renders_from_the_sidecar(tmp_path):
    """The fallback must survive: a device that connected and never streamed has no recording to
    derive a window from, and dropping the sidecar would take the 'connected but silent' view with it."""
    _link_csv(
        tmp_path, ["2026-07-10T01:00:00.000;H10;1;-70;80;;;1;AA\n", "2026-07-10T05:00:00.000;H10;1;-72;80;;;1;AA\n"]
    )
    out = timeline.build(str(tmp_path), [_dev([])], buckets=12)
    assert round(out["t1"] - out["t0"]) == 4 * 3600
    assert out["t0"] == 1783645200.0, "with no known offset the stamp is kept as it was written"
    assert [r for r in out["devices"][0]["rssi"] if r is not None]


def test_file_span_sec_reads_the_files_own_clock(tmp_path):
    p = _capture_file(tmp_path, "20260716220000", "ecg", 1300, 130)
    assert round(_nightqc.file_span_sec(str(p)), 1) == 10.0


def test_file_span_sec_is_none_when_the_layout_carries_no_device_clock(tmp_path):
    p = tmp_path / "Polar_H10_02849638_20260716220000_HR.txt"
    p.write_text(_writers.StreamWriter.HEADERS["hr"] + "\n2026-07-16T22:00:00.000;60;;;\n")
    assert _nightqc.file_span_sec(str(p)) is None


def test_file_span_sec_survives_a_partial_trailing_write(tmp_path):
    """A still-open file's last line can be half-written. Trusting it blindly would return None (or a
    parse error) for every live night — the one the monitor is actually looking at."""
    p = _capture_file(tmp_path, "20260716220000", "ecg", 1300, 130)
    with open(p, "a") as fh:
        fh.write("2026-07-16T22:00:10.0")  # torn mid-row
    assert round(_nightqc.file_span_sec(str(p)), 1) == 10.0


# ═══════════════════════════════════════════════════════════════════════════════════════════════════
# MUTATION PASS 2026-08-03 — the LINK sidecar reader's column bounds
#
# `timeline.py` measured 639 mutants, 141 surviving (77 %). Forty-three of those sat in
# `read_link_samples`, and they are almost all OFF-BY-ONE ON A COLUMN INDEX: `len(p) > i_c` → `<`,
# `> i_dev` → `>=`, `> i_r` → `or`. Every existing fixture writes a FULL row, and a full row cannot
# tell `>` from `>=` — the guards only speak when a row is SHORT.
#
# Short rows are not hypothetical here. The sidecar is appended live by `writers.LinkLogWriter` while
# the daemon runs, so the last line of a night interrupted by a power cut is torn mid-row — the exact
# case `_nightqc.file_span_sec` already has a fixture for a few hundred lines above. And the `address`
# column arrived mid-corpus, so a single night is routinely half name-keyed and half address-keyed.
#
# This is the READER of the format whose WRITER was hardened in the 2026-08-02 writers pass. A reader
# and a writer that disagree about a column produce a night that looks fine and is not.
# ═══════════════════════════════════════════════════════════════════════════════════════════════════

_LINK_HEAD = "Phone timestamp;device;connected;rssi_dbm;battery_pct;frames_dropped;frames_duplicated;link_epoch;address"


def _link(tmp_path, *rows, head=_LINK_HEAD, comment=None):
    p = tmp_path / "Tepna_20260803220000_LINK.csv"
    body = ("" if comment is None else comment + "\n") + head + "\n" + "\n".join(rows) + "\n"
    p.write_text(body)
    return p


def test_the_connected_column_is_read_the_right_way_round(tmp_path):
    """`1 if p[i_c] == "1" else 0` → `!= "1"`. The whole link timeline inverts: a night that held its
    link all the way through renders as one continuous dropout, and one that never connected renders
    as perfect. Nothing asserted BOTH polarities from the file, so the inversion was free."""
    _link(
        tmp_path,
        "2026-08-03T22:00:00.000;H10;1;-55;90;0;0;1;AA:BB:CC:DD:EE:FF",
        "2026-08-03T22:00:10.000;H10;0;;90;0;0;1;AA:BB:CC:DD:EE:FF",
    )
    got = timeline.read_link_samples(str(tmp_path))["AA:BB:CC:DD:EE:FF"]
    assert [c for _ts, c, _r in got] == [1, 0], "connected=1 means connected, and 0 means not"


def test_a_row_torn_mid_write_is_skipped_not_half_read(tmp_path):
    """`len(p) <= i_c` → `<`. The sidecar is appended live, so the last line of a night cut by a power
    cut is truncated. Under the mutant a row with exactly `i_c` fields survives the guard and
    `p[i_c]` raises IndexError out of the reader, taking the whole timeline with it."""
    _link(
        tmp_path, "2026-08-03T22:00:00.000;H10;1;-55;90;0;0;1;AA:BB:CC:DD:EE:FF", "2026-08-03T22:00:10.000;H10"
    )  # torn before `connected`
    got = timeline.read_link_samples(str(tmp_path))
    assert [c for _ts, c, _r in got["AA:BB:CC:DD:EE:FF"]] == [1], "the complete row still reads"


def test_a_row_that_stops_before_the_rssi_column_reads_a_blank_not_a_crash(tmp_path):
    """`len(p) > i_r and p[i_r].strip()` → `or`. With `or`, a row shorter than the rssi column takes
    the branch and `p[i_r]` raises. A blank rssi is the ordinary case — `LinkLogWriter` writes one
    whenever the read failed — so this is not an exotic input."""
    _link(
        tmp_path,
        "2026-08-03T22:00:00.000;H10;1",  # no rssi column at all
        "2026-08-03T22:00:10.000;H10;1;;90;0;0;1;AA:BB:CC:DD:EE:FF",
    )  # present but blank
    got = timeline.read_link_samples(str(tmp_path))
    rssis = sorted((r for v in got.values() for _ts, _c, r in v), key=lambda x: (x is not None, x))
    assert rssis == [None, None], "an absent or blank rssi is None, never a fabricated number"


def test_a_row_that_stops_before_the_device_column_is_still_bounded(tmp_path):
    """`len(p) > i_dev` → `>=`, and the same on `i_a`. Off by one in the permissive direction is an
    IndexError on a torn row; in the strict direction it silently drops a device name that is present."""
    _link(tmp_path, "2026-08-03T22:00:00.000;H10;1;-55;90;0;0;1;AA:BB:CC:DD:EE:FF")
    got = timeline.read_link_samples(str(tmp_path))
    assert list(got) == ["AA:BB:CC:DD:EE:FF"], "a full row keys on its address"


def test_a_name_only_row_folds_onto_the_address_learned_later_in_the_file(tmp_path):
    """The documented behaviour: the `address` column arrived mid-corpus, so a night is routinely half
    name-keyed. A name seen BESIDE an address folds onto it; a name never seen with one is left under
    its name rather than guessed at. Both halves asserted, because the fold is what stops one physical
    sensor being reported as two devices for the same night."""
    _link(
        tmp_path,
        "2026-08-03T22:00:00.000;H10;1;-55;90;0;0;1;",  # name only, address blank
        "2026-08-03T22:00:10.000;H10;1;-56;90;0;0;1;AA:BB:CC:DD:EE:FF",  # both -> teaches the map
        "2026-08-03T22:00:20.000;Ghost;1;-70;80;0;0;1;",
    )  # never seen with an address
    got = timeline.read_link_samples(str(tmp_path))
    assert sorted(got) == ["AA:BB:CC:DD:EE:FF", "Ghost"]
    assert len(got["AA:BB:CC:DD:EE:FF"]) == 2, "the name-only row folded onto the address"
    assert len(got["Ghost"]) == 1, "a name never seen beside an address is NOT invented onto one"


def test_the_provenance_comment_lines_are_skipped_before_the_header(tmp_path):
    """`LinkLogWriter` writes `# adapter=… hci=…` above the column line, and older sidecars have none.
    Both shapes must read — if the comment is taken as the header, every column index is wrong and the
    night reads empty."""
    _link(
        tmp_path,
        "2026-08-03T22:00:00.000;H10;1;-55;90;0;0;1;AA:BB:CC:DD:EE:FF",
        comment="# adapter=hci1 hci=AA:BB:CC:DD:E0:65",
    )
    got = timeline.read_link_samples(str(tmp_path))
    assert got and list(got) == ["AA:BB:CC:DD:EE:FF"], "the comment line is not the header"


def test_the_columns_are_found_by_NAME_not_by_position(tmp_path):
    """`idx.get("Phone timestamp", 0)` and its four siblings. Every existing fixture writes the standard
    header in the standard order, and that is the one input where a name lookup and a positional
    fallback agree — so case-flipping the key, or changing the fallback, changed nothing.

    Looking columns up by name is the whole reason the header is parsed at all. A reordered header is
    the input that proves it: if the name lookup breaks, every fallback lands on the wrong column."""
    head = "device;connected;address;Phone timestamp;rssi_dbm"  # deliberately not the write order
    _link(tmp_path, "H10;1;AA:BB:CC:DD:EE:FF;2026-08-03T22:00:00.000;-55", head=head)
    got = timeline.read_link_samples(str(tmp_path))
    assert list(got) == ["AA:BB:CC:DD:EE:FF"], "the address column was found by name"
    ((ts, c, r),) = got["AA:BB:CC:DD:EE:FF"]
    assert c == 1 and r == -55.0, "connected and rssi too"
    # READ A FLOATING SECOND WITH UTC ACCESSORS (§🔒 §5). `read_link_samples` returns the sidecar's stamp
    # as floating civil time — the components as the box wrote them — so `fromtimestamp`, which resolves
    # through the reader's zone, showed 18:00 for a 22:00 row on a UTC−4 box. The stamp is not an instant.
    assert (_dt.datetime(1970, 1, 1) + _dt.timedelta(seconds=ts)).strftime("%H:%M:%S") == "22:00:00", (
        "and the timestamp"
    )


def test_a_legacy_header_that_names_nothing_reads_at_the_documented_positions(tmp_path):
    """The FALLBACKS — `0, 1, 2, 3` — which are the pre-header column order. They exist so an old
    sidecar still reads, and nothing exercised them because every fixture has a modern header.

    This is not hypothetical: the address column arrived mid-corpus, and this reader carries explicit
    machinery for sidecars written before it. A fallback nobody tests is a legacy file nobody can read."""
    head = "a;b;c;d"  # names none of the columns
    _link(tmp_path, "2026-08-03T22:00:00.000;H10;1;-55", "2026-08-03T22:00:10.000;H10;0;-70", head=head)
    got = timeline.read_link_samples(str(tmp_path))
    assert list(got) == ["H10"], "no address column at all — the row keys on the device name"
    assert [(c, r) for _ts, c, r in got["H10"]] == [(1, -55.0), (0, -70.0)], (
        "ts/device/connected/rssi read at positions 0/1/2/3"
    )


# ══ THE TIMELINE AND THE VERDICT DESCRIBE THE SAME SESSION (2026-09-27) ════════════════════════════
# `timeline.build` picked `max(sessions, key=end)` — the session reaching the latest write — while
# `nightqc.summarize` picked the SUBSTANTIVE one, and the comment here asserted they agreed. They did not.
# Measured over the 64 nights carrying a QC summary on vigil, from the `sessions` those summaries already
# record: 56 are multi-session and the two rules choose DIFFERENTLY on 27, twice choosing a session with
# ZERO rows (2026-09-14, 2026-09-18) — so the rendered coverage window came from a session holding no data.
# Both now call `nightqc.judged_session`, which holds the rule and the measurement behind it.


def _timeline_window(night, devs):
    """The window, with the frame DECLARED — these fixtures compute their expectations with
    `.timestamp()`, so they are in the reader's frame and say so rather than making `build` recover it
    from files whose mtimes they never set (see `_declared_reader_frame`)."""
    out = _build(night, devs)
    return out["t0"], out["t1"]


def test_the_timeline_renders_the_SUBSTANTIVE_session_not_the_latest_one(tmp_path):
    """The 2026-08-15 charger shape, which is what moved `summarize` off latest-ending in the first place:
    a real night, then a shorter later session of a device sitting in its charger streaming noise. Under
    the old rule the timeline drew its whole window from the charger."""
    night = tmp_path / "2026-08-15"
    night.mkdir()
    _capture_file(night, "20260815024200", "ecg", rows=3000, fs=130.0)  # the night
    _capture_file(night, "20260815100100", "ecg", rows=1000, fs=130.0)  # the charger, later, smaller
    devs = [{"name": "Polar H10 02849638", "device_id": "02849638", "address": "AA", "streams": ["ecg"]}]
    charger_start = dt.datetime.strptime("20260815100100", "%Y%m%d%H%M%S").timestamp()
    night_start = dt.datetime.strptime("20260815024200", "%Y%m%d%H%M%S").timestamp()

    t0, t1 = _timeline_window(str(night), devs)
    assert round(t0) == round(night_start), "the window opens with the NIGHT, not the charger"
    assert t1 <= charger_start, f"and closes before the charger session begins — t1={t1} charger={charger_start}"


def test_a_file_with_an_UNREADABLE_stamp_is_skipped_for_the_WINDOW_not_for_the_night(tmp_path):
    """An unstamped file joins the session at its own mtime but contributes NO bound to the window.

    `_session_of` answers None for a name whose 14-digit run is not a real datetime, so `file_interval`
    places such a file at its mtime — it is a real one-file session and its rows are real. What it cannot
    do is bound the coverage WINDOW, because the window is built from start stamps and it has none. The
    two must not be confused: dropping the file would lose its rows, and inventing a stamp for it would
    fabricate the axis this suite refuses to fabricate anywhere else.
    """
    night = tmp_path / "2026-09-14"
    night.mkdir()
    _capture_file(night, "20260914010000", "ecg", rows=2000, fs=130.0)
    # Same layout, same device, same session window — but month 99, so the stamp is not a datetime.
    bad = night / "Polar_H10_02849638_20269999000000_ECG.txt"
    bad.write_text(
        _writers.StreamWriter.HEADERS["ecg"]
        + "\n"
        + "\n".join(";".join(["0"] * len(_writers.StreamWriter.HEADERS["ecg"].split(";"))) for _ in range(10))
        + "\n"
    )
    _end = dt.datetime.strptime("20260914010000", "%Y%m%d%H%M%S").timestamp() + 2000 / 130.0
    _os.utime(bad, (_end, _end))

    devs = [{"name": "Polar H10 02849638", "device_id": "02849638", "address": "AA", "streams": ["ecg"]}]
    t0, t1 = _timeline_window(str(night), devs)
    data_start = dt.datetime.strptime("20260914010000", "%Y%m%d%H%M%S").timestamp()
    assert round(t0) == round(data_start), "the window still opens at the STAMPED file's start"
    assert t1 > t0, "and it is a window, not a point"


def test_the_timeline_never_draws_its_window_from_a_session_with_no_rows(tmp_path):
    """The zero-row corollary, and the two real nights that forced it (2026-09-14, 2026-09-18): the later
    session carried NO rows and latest-ending selected it anyway, so the coverage window came from a
    session holding no data. A session with rows outranks one without, whatever its clock says."""
    night = tmp_path / "2026-09-14"
    night.mkdir()
    _capture_file(night, "20260914010000", "ecg", rows=2000, fs=130.0)  # the data
    _capture_file(night, "20260914120000", "ecg", rows=0, fs=130.0)  # later, and empty
    devs = [{"name": "Polar H10 02849638", "device_id": "02849638", "address": "AA", "streams": ["ecg"]}]
    empty_start = dt.datetime.strptime("20260914120000", "%Y%m%d%H%M%S").timestamp()
    data_start = dt.datetime.strptime("20260914010000", "%Y%m%d%H%M%S").timestamp()

    t0, t1 = _timeline_window(str(night), devs)
    assert round(t0) == round(data_start) and t1 <= empty_start, "the window is the session that carried data"


def test_the_timeline_and_the_QC_verdict_name_the_SAME_judged_session(tmp_path):
    """The property itself, asserted across the two modules rather than inside either: one rule, one call
    site, so they cannot drift apart again. This is the assertion that would have caught the divergence —
    each module's own tests passed throughout, because neither ever looked at the other."""
    night = tmp_path / "2026-08-15"
    night.mkdir()
    _capture_file(night, "20260815024200", "ecg", rows=3000, fs=130.0)
    _capture_file(night, "20260815100100", "ecg", rows=1000, fs=130.0)
    devs = [{"name": "Polar H10 02849638", "device_id": "02849638", "address": "AA", "streams": ["ecg"]}]

    t0, _t1 = _timeline_window(str(night), devs)
    judged = _nightqc.summarize(str(night), devs)["judged_session"]
    assert judged["start"] == round(t0), f"the verdict judged {judged['start']} and the timeline drew from {round(t0)}"


# ---------------------------------------------------------------------------------------------------
# ∅ — A STREAM WITH NO RATE AND NO DEVICE CLOCK IS NOT ZERO PERCENT CAPTURED.
#
# `_expected_hz` returns None for the O2Ring's three raw-buffer opcodes (`accraw`, `pletha`, `ppg2w`)
# on purpose — "no coverage claim for a stream we have no reference rate for" — and those same files
# carry the device-clock column blank, because those opcodes have no per-sample clock. Both established
# duration bases are therefore absent, `covered` came back 0, and the card printed `0.0 % captured`
# beside a LIVE pill: a measurement of zero standing in for an absent denominator.
# ---------------------------------------------------------------------------------------------------


def _ring_raw_file(tmp_path, stamp: str, stream: str, rows: int, hz: float, did="S8AW2100", frozen_host=False):
    """A ring raw-buffer file as the box writes it since 2026-09-07: the device-clock column BLANK.

    Before that date these opcodes wrote a literal `0` on every row, which `file_span_sec` already
    refuses (a column that never moved is not a duration). Blank or zero, the file cannot state its own
    span — only the host stamps record that the rows arrived.
    """
    head = _writers.StreamWriter.HEADERS[stream.lower()]
    cols = head.split(";")
    ns_at = cols.index("sensor timestamp [ns]")
    start = dt.datetime.strptime(stamp, "%Y%m%d%H%M%S")
    lines = [head]
    for i in range(rows):
        cells = ["0"] * len(cols)
        when = start if frozen_host else start + dt.timedelta(seconds=i / hz)
        cells[0] = when.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3]
        cells[ns_at] = ""  # the whole point: no device clock to answer from
        lines.append(";".join(cells))
    p = tmp_path / f"Wellue_O2Ring-S_{did}_{stamp}_{stream.upper()}.txt"
    p.write_text("\n".join(lines) + "\n")
    end = start.timestamp() + (0 if frozen_host else rows / hz)
    _os.utime(p, (end, end))
    return p


def _ring_dev(streams, did="S8AW2100"):
    return {
        "name": "Ring",
        "device_id": did,
        "address": "BB",
        "vendor": "Wellue",
        "model": "O2Ring-S",
        "streams": streams,
    }


def test_a_raw_stream_with_no_rate_and_no_device_clock_reports_its_HOST_span(tmp_path):
    """THE PLANT, in the shape the owner saw: `ACC (O2Ring)` reading LIVE and `0.0 % captured` in the
    same pill row, 2026-09-27 05:52. The stream was delivering — 216,000 rows over a closed 23:00→05:00
    window, worst inter-frame gap 3.10 s against a 6 s pill window — so zero was never the answer. With
    neither a nominal rate nor a device clock, the host stamps are what recorded that the rows arrived,
    and coverage ("did this stream keep delivering across the window") is a host-side question anyway.
    """
    _ring_raw_file(tmp_path, "20260926221200", "accraw", 6000, 10.0)  # 600 s of rows at 10 Hz
    out = _build(str(tmp_path), [_ring_dev(["accraw"])], buckets=12)
    st = out["devices"][0]["streams"]["accraw"]
    assert st["coverage_pct"] is not None, "the whole defect: an absent denominator read as a measurement"
    assert st["coverage_pct"] != 0.0, st
    assert st["coverage_pct"] == 100.0, st
    assert st["covered_sec"] == 600, st
    assert st["coverage_unmeasured"] == 0 and st["coverage_reason"] is None, st


def test_a_stream_with_NO_basis_at_all_refuses_with_a_reason(tmp_path):
    """When even the host stamps cannot state a span — every row inside one millisecond — there is
    nothing to measure and the honest output is a refusal naming why, not a number. The ECG beside it
    is the control: a stream with a rate and a clock is untouched by the refusal of its neighbour."""
    _ring_raw_file(tmp_path, "20260926221200", "accraw", 500, 10.0, frozen_host=True)
    _capture_file(tmp_path, "20260926221200", "ecg", 130 * 600, 130)
    out = timeline.build(str(tmp_path), [_ring_dev(["accraw"]), _dev(["ecg"])], buckets=12)
    ring = [d for d in out["devices"] if d["device_id"] == "S8AW2100"][0]["streams"]["accraw"]
    assert ring["coverage_pct"] is None, ("a stream that cannot be measured must not report a percentage at all", ring)
    assert ring["coverage_reason"] == "no-duration-basis", ring
    assert ring["coverage_unmeasured"] == 1, ring
    h10 = [d for d in out["devices"] if d["device_id"] == "02849638"][0]["streams"]["ecg"]
    assert h10["coverage_pct"] == 100.0 and h10["coverage_reason"] is None, h10


def test_a_stream_that_captured_NOTHING_still_reads_zero_percent(tmp_path):
    """THE CONTROL THAT KEEPS THE FIX FROM SWALLOWING THE REAL ZERO. A declared stream with no files is
    genuinely 0 % captured — that IS a measurement, and turning it into `null` would hide a sensor that
    never recorded behind the same text as one that cannot be measured. The two must not converge."""
    _capture_file(tmp_path, "20260926221200", "ecg", 130 * 600, 130)
    out = _build(str(tmp_path), [_dev(["ecg", "acc"])], buckets=12)
    acc = out["devices"][0]["streams"]["acc"]
    assert acc["coverage_pct"] == 0.0, ("no files is zero, not unmeasurable", acc)
    assert acc["coverage_reason"] is None and acc["coverage_unmeasured"] == 0, acc


def test_a_device_clock_stream_carries_the_new_fields_QUIET(tmp_path):
    """The control on the added fields: a stream measured the established way says so by carrying no
    qualifier at all, so the annotation appears only where it bites."""
    _capture_file(tmp_path, "20260716220000", "acc", 208 * 100, 208)
    out = _build(str(tmp_path), [_dev(["acc"], rates={"acc": 104})], buckets=12)
    acc = out["devices"][0]["streams"]["acc"]
    assert acc["coverage_pct"] == 100.0, acc
    assert acc["coverage_unmeasured"] == 0 and acc["coverage_reason"] is None, acc


def test_build_PREFERS_THE_RECORDED_OFFSET_over_the_one_it_could_infer(tmp_path):
    """🔴 THE TWO SURVIVORS THIS KILLS, named by CI's diff-scoped gate on #3296:
    `_recorded = nightqc.recorded_writer_offset(night_dir)` → `None`, and
    `(_recorded if _recorded is not None else …)` → `… and False`. Both make the timeline fall back to the
    mtime-vs-last-row vote while a recorded offset sits on disk, and nothing observed the preference.

    ⚠️ THE TWO OFFSETS MUST DIFFER, which is the whole construction — the same trap as the nightqc twin
    (#3286): a night whose recorded offset equals its inferable one passes with the preference deleted,
    because both paths return the same number and the test reports success about a mechanism it never
    exercised. So `STARTS.csv` records EDT (-14400) while the files' own stamps are what inference reads,
    and the assertion is that the RECORDED value wins AND is labelled `declared` — the basis is the part a
    reader acts on, since a declared offset is a premise and a recovered one is a measurement."""
    import writers

    _link_csv(tmp_path, ["2026-07-26T22:00:00.000;Polar H10;1;-55;80;;;2\n"])
    with open(tmp_path / writers.STARTS_NAME, "w", encoding="utf-8") as fh:
        fh.write(writers._STARTS_HEADER)
        fh.write("22:00:01 26/07/2026;4242;b89c192;no;hci0;-14400\n")
    out = timeline.build(
        str(tmp_path),
        [{"name": "Polar H10", "device_id": "02849638", "address": "AA:BB", "streams": ["ecg"]}],
    )
    wo = out["writer_offset"]
    assert wo["offset_sec"] == 14400.0, f"the RECORDED offset must win over anything inference would produce: {wo}"
    assert wo["basis"] == "declared", f"a recorded offset is a premise, never a measurement: {wo}"
    assert wo["frame"] == "absolute", wo


# ── read_link_samples: the event column, torn cells and paths that cannot be read ─────────────────────
_LINK_HEAD = "Phone timestamp;device;connected;rssi_dbm;battery_pct;link_epoch;address;battery_mv;event"
_LINK_ROW = "2026-08-20T23:00:00;Ring;1;-60;;1;AA;;"


def _link_file(folder, *lines, head=_LINK_HEAD, name="x_LINK.csv"):
    folder.mkdir(exist_ok=True)
    (folder / name).write_bytes(("\n".join(["# adapter=X hci=hci0", head, *lines]) + "\n").encode("latin-1"))
    return str(folder)


@pytest.mark.parametrize("mark", ["connect", "disconnect", " ", "X"])
def test_any_mark_in_the_event_column_is_an_edge_and_no_sample(tmp_path, mark):
    assert timeline.read_link_samples(_link_file(tmp_path, _LINK_ROW + mark)) == {}


@pytest.mark.parametrize("name", ["eventX", "event "])
def test_a_column_with_a_name_like_event_marks_no_edge(tmp_path, name):
    head = _LINK_HEAD.removesuffix("event") + name
    got = timeline.read_link_samples(_link_file(tmp_path, _LINK_ROW + "connect", head=head))
    assert [r for _t, _c, r in got["AA"]] == [-60]


def test_a_row_torn_just_before_the_event_cell_is_still_a_sample(tmp_path):
    torn = _LINK_ROW.removesuffix(";")
    assert len(torn.split(";")) == _LINK_HEAD.split(";").index("event")
    assert [r for _t, _c, r in timeline.read_link_samples(_link_file(tmp_path, torn))["AA"]] == [-60]


def test_the_device_is_found_by_its_column_name_and_a_torn_one_keeps_the_address(tmp_path):
    """The device column stands last here. The first row has no address, so only the name can place it."""
    head = "Phone timestamp;connected;address;rssi_dbm;device"
    named = _link_file(tmp_path / "a", "2026-08-20T23:00:00;1;;-60;Ring", head=head)
    assert list(timeline.read_link_samples(named)) == ["Ring"]
    torn = _link_file(tmp_path / "b", "2026-08-20T23:00:00;1;AA;-61", head=head)
    assert [r for _t, _c, r in timeline.read_link_samples(torn)["AA"]] == [-61]


def test_the_fraction_of_a_second_is_kept(tmp_path):
    rows = [_LINK_ROW, _LINK_ROW.replace("23:00:00", "23:00:00.750000").replace("-60", "-61")]
    at = {r: t for t, _c, r in timeline.read_link_samples(_link_file(tmp_path, *rows))["AA"]}
    assert at[-61] - at[-60] == 0.75, "the later stamp is the later sample, by 750 ms"


def test_a_byte_that_is_not_utf8_costs_no_sample(tmp_path):
    got = timeline.read_link_samples(_link_file(tmp_path, _LINK_ROW.replace("Ring", "Ring\xff")))
    assert [r for _t, _c, r in got["AA"]] == [-60]


def _one_warning(caplog):
    (rec,) = [r for r in caplog.records if r.levelname == "WARNING"]
    assert rec.exc_info and isinstance(rec.exc_info[1], OSError), "the journal keeps the cause"
    return rec.getMessage()


def test_a_folder_that_cannot_be_listed_is_named_and_the_next_one_is_read(tmp_path, caplog):
    gone = str(tmp_path / "gone")
    got = timeline.read_link_samples([gone, _link_file(tmp_path / "good", _LINK_ROW)])
    assert len(got["AA"]) == 1
    assert _one_warning(caplog) == (
        f"timeline: {gone} cannot be listed, so its link history is absent rather than empty"
    )


def test_a_file_that_cannot_be_read_is_named_and_the_next_one_is_read(tmp_path, caplog):
    bad = tmp_path / "a_LINK.csv"
    bad.mkdir()  # a folder with the name of a sidecar: `open` fails for root too
    got = timeline.read_link_samples(_link_file(tmp_path, _LINK_ROW, name="b_LINK.csv"))
    assert len(got["AA"]) == 1
    assert _one_warning(caplog) == f"timeline: {bad} is unreadable, so its samples are missing from the link history"


def test_a_device_with_no_id_has_no_coverage_figure_and_says_why(tmp_path):
    """No filename can name such a device, so nobody looked for its files: 0 % would be a measurement
    that no one made. The control beside it HAS an id and no file, and its 0 % is a true zero."""
    _capture_file(tmp_path, "20260726230000", "ecg", 130 * 600, 130)
    nameless = [_dev(["ecg"], did=None), _dev(["ecg"], did="  ")]
    out = _build(str(tmp_path), [*nameless, _dev(["ecg"], did="09999999"), _dev(["ecg"])], buckets=12)
    got = [[d["streams"]["ecg"][k] for k in ("coverage_pct", "covered_sec", "coverage_reason")] for d in out["devices"]]
    assert got == [[None, None, "no-device-id"]] * 2 + [[0.0, 0, None], [100.0, 600, None]]
    # With no writer offset either, the id is the reason to name: the offset would not have helped it.
    unframed = timeline.build(str(tmp_path), nameless[:1], buckets=12)["devices"][0]["streams"]["ecg"]
    assert unframed["coverage_reason"] == "no-device-id", unframed


def test_a_past_id_alone_is_enough_to_find_the_files(tmp_path):
    """The rule asks for any id the files can carry, so a device known by an alias keeps its figure."""
    _capture_file(tmp_path, "20260726230000", "ecg", 130 * 600, 130)
    dev = {**_dev(["ecg"], did=None), "device_id_aliases": ["02849638"]}
    st = _build(str(tmp_path), [dev], buckets=12)["devices"][0]["streams"]["ecg"]
    assert (st["coverage_pct"], st["coverage_reason"]) == (100.0, None), st


def test_two_link_samples_of_one_millisecond_do_not_stop_the_sort(tmp_path):
    """One of the two rows has no RSSI. A sort on the whole sample compares None with a number and
    raises; on the time alone the rows of one instant keep the order in which they were written."""
    row = "2026-07-26T01:00:00.000;H10;1;{};80;;;1;AA\n"
    early = "2026-07-26T00:59:00.000;H10;1;-60;80;;;1;AA\n"
    _link_csv(tmp_path, [row.format("-70"), row.format(""), early])
    got = timeline.read_link_samples(str(tmp_path))["AA"]
    assert [(c, r) for _, c, r in got] == [(1, -60.0), (1, -70.0), (1, None)]
    assert got[0][0] == got[1][0] - 60

    link = {"AA": [(5.0, 1, -70.0)], "H10": [(5.0, 1, None), (4.0, 0, None)]}
    assert timeline.merge_link_samples(link, ["AA", "H10"]) == [(4.0, 0, None), (5.0, 1, -70.0), (5.0, 1, None)]


def test_a_link_story_shorter_than_the_strip_leaves_the_rest_as_it_is():
    assert timeline.apply_link_states(["idle", "gap"], [0], []) == ["nosignal", "gap"]
    assert timeline.apply_link_states(["idle", "gap"], [], [True]) == ["wedged", "gap"]


def test_an_empty_key_and_a_repeated_key_do_not_end_the_merge():
    link = {"AA": [(1.0, 1, None)], "H10": [(2.0, 1, None)]}
    assert timeline.merge_link_samples(link, ["", "AA", "AA", "H10"]) == [(1.0, 1, None), (2.0, 1, None)]


def test_a_row_that_gives_no_sample_does_not_end_the_file(tmp_path):
    """A short row, a row whose stamp cannot be read, and then a good row."""
    rows = ["2026-08-20T23:00:00;Ring", _LINK_ROW.replace("2026-08-20", "2026-13-20"), _LINK_ROW]
    assert [r for _t, _c, r in timeline.read_link_samples(_link_file(tmp_path, *rows))["AA"]] == [-60]


def test_a_signal_strength_that_is_no_number_is_absent(tmp_path):
    got = timeline.read_link_samples(_link_file(tmp_path, _LINK_ROW.replace("-60", "weak")))
    assert [r for _t, _c, r in got["AA"]] == [None]


def test_a_folder_whose_only_file_states_no_start_still_gives_a_timeline(tmp_path):
    p = _capture_file(tmp_path, "20260710220000", "ecg", 130, 130)
    p.rename(tmp_path / "Polar_H10_02849638_ECG.txt")
    assert [f["session"] for f in timeline._data_files(str(tmp_path))] == [None], "the case under test"
    out = _build(str(tmp_path), [_dev(["ecg"], rates={"ecg": 130})], buckets=4)
    assert set(out["devices"][0]["streams"]) == {"ecg"}
