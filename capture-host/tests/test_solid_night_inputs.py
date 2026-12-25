# tepna-capture — tests/test_solid_night_inputs.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The SOLID-NIGHT band suppliers (SOLID-NIGHT-2026-09-23-BRIEF §3.4, amendments A1–A6), each term read from
a synthetic night laid out exactly as the box writes one (checked against 2026-09-23 on vigil): per-stream
`…SEAMS.txt` / `…RUNS.txt` sidecars, `PMDNEG.csv`, the ring's `RTCLOG.csv` and SpO₂ `.meta.json`, and the
loss audit's `wear` + per-gap `gaps`. A 2 Hz primary stream keeps the completeness arithmetic exact."""

import os
import time as _time
import datetime as dt

import pytest
import json
import pathlib as _pathlib

import loss_audit as _la
import solid_night_inputs as si
import writers as _writers

pytestmark = pytest.mark.usefixtures("no_host_journal")

H10 = {"name": "Polar H10 02849638", "model": "H10"}
BASE = "Polar_H10_02849638_20260920230000"
T0 = dt.datetime(2026, 9, 20, 23, 0, 0)


BATCH = 4  # rows per synthetic BLE batch: the residual is constant inside one, so anchors = batches


def _ecg(d, seconds=200, rate=2.0, name=BASE, skip=(), dev_jit=True, host_jit=True, dev_ppm=0.0, t0=None):
    """A synthetic ECG stream with a REALISTIC device axis, which is a requirement and not a nicety.

    `clock.js` (CK_AXIS_DRAWN_SHARE) says a uniform synthetic device column is by construction
    indistinguishable from a fabricated one, and instructs a consumer moving to `deviceDrawn` to re-cut
    its fixtures. This column used to advance by exactly 1 ns per row, so every night built from it
    would have scored as a DRAWN axis. `dev_jit=False` re-creates that column deliberately, for the
    test that asserts the drawn detector fires.

    The host stamp follows the brief's model — one arrival per batch, `arrival + k/fs` within it — so
    the residual is constant inside a batch and steps between them. Jitter is NON-POSITIVE and skips
    the first and last batch, so no row crosses a second boundary and the completeness arithmetic that
    every other test in this file depends on is unchanged.
    """
    rows = ["Phone timestamp;sensor timestamp [ns];timestamp [ms];ecg [uV]"]
    n = int(seconds * rate) + 1
    for i in range(n):
        if i in skip:
            continue
        ns = int(i / rate * 1e9 * (1.0 + dev_ppm / 1e6)) + ((i * 7919) % 211 if dev_jit else 0)
        # POSITIVE, deliberately: `rows_between` truncates to whole seconds, so a NEGATIVE jitter on a
        # row landing exactly on a second pulls it into the previous bucket and changes a completeness
        # count. Rows here sit at .000/.500, so +1..+5 ms cannot cross a boundary in either direction.
        jit = 0 if (not host_jit or i < BATCH or i >= n - BATCH) else (1 + (i // BATCH) % 5)
        t = (t0 or T0) + dt.timedelta(seconds=i / rate, milliseconds=jit)
        rows.append(f"{t.isoformat(timespec='milliseconds')};{ns};{i};100")
    (d / f"{name}_ECG.txt").write_text("\n".join(rows) + "\n")


def _seams(d, rate="2", examined=10, name=BASE, stream="ECG"):
    lines = ["# stream=ecg rule=clock-seam bound_ms=60000 unit=ms basis=device-minus-host", "phone_ts;idx"]
    if rate is not None:
        lines.append(f"# pmd stream=ecg negotiated=yes rate={rate} offered={rate} configured= assumed=")
    lines.append(f"# final stream=ecg seams=0 examined={examined}")
    (d / f"{name}_{stream}SEAMS.txt").write_text("\n".join(lines) + "\n")


def _seam_rows(d, rows, name=BASE, stream="ECG", examined=10):
    """A SEAMS sidecar carrying real step rows, in the writer's own format.

    `rows` is [(host_ms_offset_from_T0, device_step_ms)] — the two columns `recorded_seams` joins on.
    The writer's own header is reproduced because the reader must skip it, and the `idx` column is
    written with a value the reader must NOT use (see `recorded_seams`: `idx` counts clocked samples,
    the reader joins on `phone_ts`). A wrong value there is therefore a decoy, not a fixture bug.
    """
    lines = [
        "# stream=ecg rule=clock-seam bound_ms=60000 unit=ms basis=device-minus-host",
        "phone_ts;idx;device_step_ms;phone_delta_ms;residual_ms;host_offset_ms;at_rel_ms",
    ]
    for ms, step in rows:
        t = T0 + dt.timedelta(milliseconds=ms)
        lines.append(
            f"{t.strftime('%Y-%m-%dT%H:%M:%S.')}{t.microsecond // 1000:03d};999999;{step:.3f};0.000;{step:.3f};0.000;0.000"
        )
    lines.append(f"# final stream=ecg seams={len(rows)} examined={examined}")
    (d / f"{name}_{stream}SEAMS.txt").write_text("\n".join(lines) + "\n")


def _close_line(waveform, errors=0):
    """The line `_RunSidecar.close` writes last, for a writer that examined every row of this file."""
    return f"# runs=0 errors={errors} examined={_writers._existing_rows(str(waveform))} channels=1\n"


def _runs(d, stream, min_run=True, name=BASE):
    # THE PLACEHOLDER CARRIES A DATA ROW, and it has to: `validity` now excludes a ZERO-ROW waveform as
    # an empty session, so a header-only stand-in would make every fixture using this helper report one
    # — which is not what any of them means. The file exists here to be the sidecar's pair, i.e. to
    # represent a session that RECORDED something. A fixture must carry the property the code reasons
    # about; this one used to omit it because nothing read the rows.
    (d / f"{name}_{stream}.txt").exists() or (d / f"{name}_{stream}.txt").write_text(
        "Phone timestamp;x\n2026-09-20T23:00:00.000;1\n"
    )
    head = f"# stream={stream.lower()} rule=stuck" + (" min_run=30" if min_run else "")
    (d / f"{name}_{stream}RUNS.txt").write_text(
        head + "\nPhone timestamp;stream\n" + _close_line(d / f"{name}_{stream}.txt")
    )


def _audit(
    d,
    *,
    gaps=(),
    reason="doff",
    end="2026-09-20T23:03:00",
    file=f"{BASE}_ECG.txt",
    journal="read",
    wear=None,
    gaps_key=True,
    clock_events=(),
):
    dev = {
        "file": file,
        "wear": wear
        if wear is not None
        else {"available": True, "worn_end": {"at": end, "reason": reason, "file": file}},
    }
    if gaps_key:
        dev["gaps"] = [{"at": a, "s": s, "cause": c} for a, s, c in gaps]
    obj = {"journal": journal, "devices": {H10["name"]: dev}}
    # `clock_events=None` is "journalctl was unavailable", `()` is "read, and nothing happened", and
    # omitting the key entirely is an audit written before the record existed. Three different absences,
    # and A5 must tell them apart, so the fixture can produce each.
    if clock_events != "absent":
        obj["clock_events"] = None if clock_events is None else list(clock_events)
    (d / "LOSS-AUDIT.json").write_text(json.dumps(obj))


def _good_h10(d, **audit):
    _ecg(d)
    _seams(d)
    _runs(d, "ECG")
    _runs(d, "ACC")
    _audit(d, **audit)


def _bands(d, devices=(H10,)):
    return si.score_devices(str(d), list(devices))


# ── the whole path, one device ──────────────────────────────────────────────────────────────────────


def test_a_clean_h10_now_passes_EVERY_term_including_the_timebase(tmp_path):
    _good_h10(tmp_path)
    b = _bands(tmp_path)[H10["name"]]["bands"]
    assert {k: v["status"] for k, v in b.items()} == {
        "continuity": "PASS",
        "completeness": "PASS",
        "validity": "PASS",
        "clocks": "PASS",
        "timebase": "PASS",
        # `rtc` joins the set on 2026-10-04 and is NOT_APPLICABLE for a Polar: the H10 keeps no RTC log,
        # so the band was examined and the rule does not bind. An EQUALITY here is why a new band cannot
        # arrive unannounced — which is the point of pinning the set rather than a floor.
        "rtc": "NOT_APPLICABLE",
    }
    # A5 HAS NOW RUN, and this is the assertion that changes: a clean axis with the record set readable
    # and no candidate PASSES. Until the tripwire was built every night read UNKNOWN here by
    # construction, so the 14-night run could never start — this is the term that unblocked it.
    assert b["timebase"]["status"] == "PASS"
    # A PASS publishes what it passed ON — the rate, the span, and which record sources were read. A band
    # that goes silent on success makes a healthy night unauditable later.
    assert "an independent clock at +0 ppm over 3 min" in b["timebase"]["reason"]
    assert "the A5 tripwire found no unrecorded shift" in b["timebase"]["reason"]
    assert "seam sidecar + journal clock events + CLOCKSYNC.csv" in b["timebase"]["reason"]


def test_an_absent_primary_is_no_wear_or_radio_down_never_a_pass(tmp_path):
    b = _bands(tmp_path)[H10["name"]]["bands"]
    assert b == {"presence": {"status": "UNKNOWN", "reason": "no-wear or radio down — indistinguishable (§3.2)"}}


def test_a_model_with_no_stream_map_is_unknown(tmp_path):
    b = _bands(tmp_path, [{"name": "X", "model": "Nope"}])["X"]["bands"]
    assert b["presence"]["status"] == "UNKNOWN" and "'Nope'" in b["presence"]["reason"]


def test_no_loss_audit_leaves_the_interval_terms_unknown_and_still_scores_the_rest(tmp_path):
    _ecg(tmp_path)
    _seams(tmp_path)
    _runs(tmp_path, "ECG")
    b = _bands(tmp_path)[H10["name"]]["bands"]
    assert b["continuity"] == {"status": "UNKNOWN", "reason": "LOSS-AUDIT.json absent or unreadable"}
    assert b["completeness"]["status"] == "UNKNOWN" and b["validity"]["status"] == "PASS"


def test_a_worn_end_that_is_not_doff_is_indistinguishable_from_loss(tmp_path):
    _good_h10(tmp_path, reason="link-loss")
    b = _bands(tmp_path)[H10["name"]]["bands"]
    assert b["continuity"]["status"] == "UNKNOWN" and "`link-loss` — doff or loss" in b["continuity"]["reason"]
    assert b["completeness"]["reason"] == b["continuity"]["reason"]


# ── worn_interval ───────────────────────────────────────────────────────────────────────────────────


def test_worn_interval_refuses_every_missing_piece(tmp_path):
    _ecg(tmp_path)
    p = str(tmp_path / f"{BASE}_ECG.txt")
    spans = {p: si.first_last(p)}
    assert si.worn_interval({}, [], {})[2] == "no primary file this night"
    assert si.worn_interval({}, [p], {p: (None, None)})[2] == "the primary stream carries no readable row stamp"
    assert "has no entry" in si.worn_interval(None, [p], spans)[2]
    assert "older than #3010" in si.worn_interval({"wear": None}, [p], spans)[2]
    assert (
        "no wear-end rule"
        in si.worn_interval({"wear": {"available": False, "reason": "no wear-end rule for model 'X'"}}, [p], spans)[2]
    )
    assert "gives no reason" in si.worn_interval({"wear": {"available": False}}, [p], spans)[2]
    assert "no file end" in si.worn_interval({"wear": {"available": True, "worn_end": None}}, [p], spans)[2]
    assert si.worn_interval(
        {"wear": {"available": True, "worn_end": {"at": "2026-09-20T23:03:00", "reason": "doff"}}}, [p], spans
    ) == (T0, dt.datetime(2026, 9, 20, 23, 3), None)


# ── continuity ──────────────────────────────────────────────────────────────────────────────────────


def _cont(tmp_path, **audit):
    _good_h10(tmp_path, **audit)
    return _bands(tmp_path)[H10["name"]]["bands"]["continuity"]


def test_continuity_without_a_journal_cannot_attribute(tmp_path):
    assert "could not read the journal" in _cont(tmp_path, journal="unavailable — every gap is unattributed")["reason"]


def test_continuity_without_per_gap_times_is_unknown(tmp_path):
    assert _cont(tmp_path, gaps_key=False) == {"status": "UNKNOWN", "reason": "no per-gap times in the loss audit"}


def test_an_audit_of_a_file_that_does_not_cover_the_worn_interval_is_not_examined(tmp_path):
    """2026-09-10: the audit's one file was the previous night's tail — its empty gap list meant nothing."""
    assert "does not cover" in _cont(tmp_path, file="some_other_night_ECG.txt")["reason"]
    late = tmp_path / "late"  # the worn end lies past the audited file's last row
    late.mkdir()
    assert "does not cover" in _cont(late, end="2026-09-20T23:59:00")["reason"]


def test_a_daemon_regression_inside_the_worn_interval_fails_and_one_outside_does_not(tmp_path):
    out = _cont(tmp_path, gaps=[("2026-09-20T23:01:00", 2.0, "daemon:clock re-sync")])
    assert out == {"status": "FAIL", "reason": "daemon regression inside the worn interval: daemon:clock re-sync"}
    d = tmp_path / "outside"
    d.mkdir()
    assert _cont(d, gaps=[("2026-09-20T23:10:00", 900.0, "daemon:not-worn drop")])["status"] == "PASS"


def test_a_no_journal_gap_inside_is_unknown(tmp_path):
    assert _cont(tmp_path, gaps=[("2026-09-20T23:01:00", 1.0, si.NO_JOURNAL)])["status"] == "UNKNOWN"


def test_unattributed_fails_on_minutes_or_on_count(tmp_path):
    assert _cont(tmp_path, gaps=[("2026-09-20T23:01:00", 60.0, "unattributed")])["status"] == "FAIL"
    d = tmp_path / "count"
    d.mkdir()
    five = [(f"2026-09-20T23:0{i}:10", 1.0, "unattributed") for i in range(1, 3)] * 2 + [
        ("2026-09-20T23:02:30", 1.0, "unattributed")
    ]
    out = _cont(d, gaps=five)
    assert out["status"] == "FAIL" and out["reason"].startswith("5 unattributed gap(s)")
    d4 = tmp_path / "four"
    d4.mkdir()
    assert _cont(d4, gaps=five[:4])["status"] == "PASS"


def test_link_drops_fail_at_one_percent_of_the_worn_interval(tmp_path):
    assert _cont(tmp_path, gaps=[("2026-09-20T23:01:00", 1.8, "link:timeout / not found")])["status"] == "FAIL"
    d = tmp_path / "under"
    d.mkdir()
    assert _cont(d, gaps=[("2026-09-20T23:01:00", 1.7, "link:timeout / not found")])["status"] == "PASS"


def test_a_device_cause_inside_the_interval_is_not_a_continuity_failure(tmp_path):
    assert _cont(tmp_path, gaps=[("2026-09-20T23:01:00", 30.0, "device:powered off")])["status"] == "PASS"


def test_a_zero_length_interval_skips_the_link_fraction_rather_than_divide(tmp_path):
    _good_h10(tmp_path)
    p = str(tmp_path / f"{BASE}_ECG.txt")
    audit = json.loads((tmp_path / "LOSS-AUDIT.json").read_text())
    dev = audit["devices"][H10["name"]]
    dev["gaps"] = [{"at": "2026-09-20T23:00:00", "s": 5.0, "cause": "link:dbus busy"}]
    assert si.continuity(audit, dev, T0, T0, {p: si.first_last(p)})["status"] == "PASS"


# ── completeness and the negotiated rate ────────────────────────────────────────────────────────────


def test_completeness_counts_rows_only_inside_the_worn_interval(tmp_path):
    """The H10 of 09-23 kept emitting rows for 27½ min after doff; those rows must not rescue a short night."""
    _good_h10(tmp_path, end="2026-09-20T23:03:00")
    assert _bands(tmp_path)[H10["name"]]["bands"]["completeness"]["status"] == "PASS"


def test_completeness_fails_below_99_and_above_101_percent(tmp_path):
    _ecg(tmp_path, skip=set(range(10, 20)))
    _seams(tmp_path)
    _audit(tmp_path)
    out = _bands(tmp_path)[H10["name"]]["bands"]["completeness"]
    # 361 rows in [23:00:00, 23:03:00], less the 10 skipped, plus 23:03:00.5 (whole-second stamps — see
    # `rows_between`): 352 of 360.
    assert out["status"] == "FAIL" and "352 rows against 360 expected at 2 Hz" in out["reason"]
    d = tmp_path / "over"
    d.mkdir()
    _ecg(d, rate=2.2)
    _seams(d)
    _audit(d)
    assert _bands(d)[H10["name"]]["bands"]["completeness"]["status"] == "FAIL"


def test_the_rate_falls_back_to_pmdneg_and_never_to_a_nominal(tmp_path):
    _ecg(tmp_path)
    _seams(tmp_path, rate=None)
    _audit(tmp_path)
    (tmp_path / "PMDNEG.csv").write_text(
        "Phone timestamp;device;address;stream;requested_hz;offered_hz;chosen_hz;ack;how\n"
        "t;Polar H10 02849638;a;acc;;;200;ok;negotiated\n"
        "t;Polar H10 02849638;a;ecg;;;nan-ish;ok;negotiated\n"
        "t;Polar H10 02849638;a;ecg;;;0;ok;negotiated\n"
        "short;row\n"
        "t;Polar H10 02849638;a;ecg;;130;2;ok;negotiated\n"
    )
    p = str(tmp_path / f"{BASE}_ECG.txt")
    assert si.negotiated_rate(str(tmp_path), H10["name"], "H10", p) == (2.0, "PMDNEG.csv")
    (tmp_path / "PMDNEG.csv").write_text("Phone timestamp;device\nt;Polar H10 02849638;a;ecg;;;130;refused;x\n")
    assert si.negotiated_rate(str(tmp_path), H10["name"], "H10", p)[0] is None  # an unacknowledged rate is none
    (tmp_path / "PMDNEG.csv").unlink()
    (tmp_path / f"{BASE}_ECGSEAMS.txt").unlink()
    r = si.negotiated_rate(str(tmp_path), H10["name"], "H10", p)
    assert r == (None, "negotiated rate not written beside the stream (#2912)")
    assert _bands(tmp_path)[H10["name"]]["bands"]["completeness"]["reason"] == r[1]


def test_a_pmd_line_with_a_zero_rate_is_not_a_rate(tmp_path):
    _ecg(tmp_path)
    _seams(tmp_path, rate="0")
    p = str(tmp_path / f"{BASE}_ECG.txt")
    assert si.negotiated_rate(str(tmp_path), H10["name"], "H10", p)[0] is None


def test_primary_files_that_disagree_on_rate_are_unknown(tmp_path):
    _ecg(tmp_path)
    _seams(tmp_path)
    _ecg(tmp_path, name="Polar_H10_02849638_20260920230500")
    _seams(tmp_path, rate="3", name="Polar_H10_02849638_20260920230500")
    p = [str(tmp_path / f"{BASE}_ECG.txt"), str(tmp_path / "Polar_H10_02849638_20260920230500_ECG.txt")]
    out = si.completeness(str(tmp_path), H10["name"], "H10", p, T0, T0 + dt.timedelta(seconds=10))
    assert out == {"status": "UNKNOWN", "reason": "the primary files disagree on their rate: [2.0, 3.0]"}
    assert (
        si.completeness(str(tmp_path), H10["name"], "H10", p[:1], T0, T0)["reason"] == "the worn interval has no length"
    )


def test_the_rings_spo2_takes_the_rate_its_writer_declared(tmp_path):
    spo2 = tmp_path / "Wellue_O2Ring-S_S8AW2100_20260920230000_SPO2.csv"
    spo2.write_text("Time,Oxygen Level\n23:00:00 20/09/2026,97\n")
    assert si.negotiated_rate(str(tmp_path), "Wellue O2Ring-S", "O2Ring-S", str(spo2))[1].startswith("no rate declared")
    (tmp_path / (spo2.name + ".meta.json")).write_text(
        json.dumps({"acquisition_evidence": {"signal": "spo2_hr_motion@1Hz"}})
    )
    assert si.negotiated_rate(str(tmp_path), "Wellue O2Ring-S", "O2Ring-S", str(spo2)) == (
        1.0,
        "declared in the acquisition evidence (A6)",
    )
    assert si.stream_files(str(tmp_path), "O2Ring-S", "SPO2") == [str(spo2)]
    assert si.first_last(str(spo2))[0] == T0


# ── validity (A4) and clocks ────────────────────────────────────────────────────────────────────────


def test_validity_needs_every_waveforms_sidecar_and_its_own_min_run(tmp_path):
    assert si.validity(str(tmp_path), "H10")["reason"].startswith("no waveform file")
    _ecg(tmp_path)
    assert "`Polar_H10_02849638_20260920230000_ECGRUNS.txt` absent" in si.validity(str(tmp_path), "H10")["reason"]
    _runs(tmp_path, "ECG", min_run=False)
    assert "publishes no min_run" in si.validity(str(tmp_path), "H10")["reason"]
    _runs(tmp_path, "ECG")
    assert si.validity(str(tmp_path), "H10")["status"] == "PASS"


def test_clocks_from_a_seam_sidecar_that_examined_rows_or_from_the_rings_rtc_read(tmp_path):
    assert si.clocks(str(tmp_path), "H10")["status"] == "UNKNOWN"
    _seams(tmp_path, examined=0)
    assert si.clocks(str(tmp_path), "H10")["status"] == "UNKNOWN"
    _seams(tmp_path, examined=5)
    assert si.clocks(str(tmp_path), "H10")["status"] == "PASS"
    rtc = tmp_path / "Wellue_O2Ring-S_S8AW2100_20260920230000_RTCLOG.csv"
    rtc.write_text("Phone timestamp;event;rtc_offset_s\nt;push;\nt;read;\n")
    assert si.clocks(str(tmp_path), "O2Ring-S")["status"] == "UNKNOWN"
    rtc.write_text("Phone timestamp;event;rtc_offset_s\nt;read;-1.6\n")
    assert si.clocks(str(tmp_path), "O2Ring-S")["status"] == "PASS"


# ── the expected list (§3.2) and read_json ──────────────────────────────────────────────────────────


def test_an_optional_backup_is_expected_only_on_a_night_it_captured(tmp_path):
    coospo = {"name": "COOSPO 808S", "model": "HRM808S", "optional": True}
    spare = {"name": "spare H10", "model": "H10", "optional": True}
    assert si.expected_devices(str(tmp_path), [coospo, spare, H10, "junk"]) == [H10]
    _ecg(tmp_path)
    assert si.expected_devices(str(tmp_path), [coospo, spare, H10]) == [spare, H10]


def test_read_json_refuses_absent_broken_and_non_object_files(tmp_path):
    assert si.read_json(str(tmp_path / "none.json")) is None
    (tmp_path / "bad.json").write_text("{")
    assert si.read_json(str(tmp_path / "bad.json")) is None
    (tmp_path / "list.json").write_text("[1]")
    assert si.read_json(str(tmp_path / "list.json")) is None


# ── §3.4 timebase · the residual pass (PR-B) ────────────────────────────────────────────────────────
def _tb(d, clock_events=(), **kw):
    _ecg(d, **kw)
    _seams(d)
    _runs(d, "ECG")
    _runs(d, "ACC")
    _audit(d, clock_events=clock_events)
    return _bands(d)[H10["name"]]["bands"]["timebase"]


def test_the_realistic_fixture_is_not_read_as_drawn(tmp_path):
    """A CONTROL ON THE FIXTURE ITSELF. Every timebase assertion below is vacuous if the re-cut axis
    still concentrates: the drawn branch would short-circuit them all with a passing-looking UNKNOWN."""
    _ecg(tmp_path)
    scan = si.residual_scan(str(tmp_path / f"{BASE}_ECG.txt"), None, None)
    assert scan["reason"] is None
    assert scan["drawn_share"] < si.TB_DRAWN_SHARE, scan["drawn_share"]


def test_a_uniform_device_column_is_drawn_and_never_yields_a_rate(tmp_path):
    """`independent` CANNOT see this — a coarse counter reads as MORE independent, not less."""
    tb = _tb(tmp_path, dev_jit=False)
    assert tb["status"] == "UNKNOWN"
    # the SHARE, not just the word: a mutated tally still says "DRAWN"
    assert "DRAWN (100.0 % modal delta)" in tb["reason"], tb["reason"]


def test_a_host_column_that_only_rounds_the_device_is_not_a_second_clock(tmp_path):
    tb = _tb(tmp_path, host_jit=False)
    assert tb["status"] == "UNKNOWN"
    # the SPREAD itself: an inert host measures exactly 0.00 ms, not merely "small"
    assert "residual spread 0.00 ms" in tb["reason"], tb["reason"]


def test_an_implausible_rate_is_refused_never_corrected(tmp_path):
    tb = _tb(tmp_path, dev_ppm=200000.0)
    assert tb["status"] == "FAIL"
    # THE RATE ITSELF. A device 200000 ppm fast makes (host - device) FALL, so the reported rate is
    # NEGATIVE; pinning the number observes the formula rather than the branch it took. Without it,
    # every mutation of `ppm = (tailv - lead) / 1000.0 / span_s * 1e6` survived.
    assert "-188853 ppm over 3 min" in tb["reason"], tb["reason"]


def test_a_stream_with_no_device_column_says_so_rather_than_scoring_it(tmp_path):
    _ecg(tmp_path)
    (tmp_path / f"{BASE}_ECG.txt").write_text("Phone timestamp;ecg [uV]\n2026-09-20T23:00:00.000;100\n")
    _seams(tmp_path)
    _runs(tmp_path, "ECG")
    _runs(tmp_path, "ACC")
    _audit(tmp_path)
    tb = _bands(tmp_path)[H10["name"]]["bands"]["timebase"]
    assert tb["status"] == "UNKNOWN"
    assert "no device clock" in tb["reason"]


def test_anchors_are_batches_not_rows(tmp_path):
    """The brief's model: the residual is constant inside a batch, so one boundary = one anchor. A
    per-row anchor set would be BATCH times larger and would be an interpolation, not a measurement."""
    # At a REALISTIC row rate: the 1 s floor exists for a 130 Hz stream, where it is far coarser than
    # the batch period. At this file's usual 2 Hz the floor would fire every other row and the batch
    # structure would be invisible — a property of the fixture, not of the detector.
    _ecg(tmp_path, seconds=100, rate=20.0)
    scan = si.residual_scan(str(tmp_path / f"{BASE}_ECG.txt"), None, None)
    rows = 2001
    assert len(scan["anchors"]) < rows / 2, len(scan["anchors"])


def test_a_healthy_axis_stops_when_the_A5_RECORD_SET_cannot_be_read(tmp_path):
    """§∅: the tripwire must not fire without the records to check against, and it must not PASS over an
    unexamined term either. A `LOSS-AUDIT.json` written before the clock-event record existed carries no
    `clock_events` key at all, which is an absence and not an empty record set."""
    tb = _tb(tmp_path, clock_events="absent")
    assert tb["status"] == "UNKNOWN"
    # a bounded, non-drifting host jitter is a REAL clock with NO rate: +0 ppm is the measurement.
    assert "an independent clock at +0 ppm over 3 min" in tb["reason"], tb["reason"]
    assert "A5 record set could not be read" in tb["reason"]
    assert "predates the clock-event record" in tb["reason"]


def test_an_unreadable_stream_is_named_not_scored(tmp_path):
    scan = si.residual_scan(str(tmp_path / "nope_ECG.txt"), None, None)
    assert "could not be opened" in scan["reason"]


def test_short_and_unparseable_rows_are_skipped_never_defaulted(tmp_path):
    """§∅: a row that measures nothing contributes nothing — it is not a zero anchor."""
    f = tmp_path / "x.txt"
    f.write_text(
        "Phone timestamp;sensor timestamp [ns];ecg\n"
        "2026-09-20T23:00:00.000\n"  # short: no ns column at all
        "not-a-stamp;5;1\n"  # unparseable stamp
        "2026-09-20T23:00:01.000;not-an-int;1\n"  # unparseable ns
        "2026-09-20T23:00:02.000;2000000000;1\n"
        "2026-09-20T23:00:03.000;3000000123;1\n"
        "2026-09-20T23:00:04.000;4000000456;1\n"
    )
    scan = si.residual_scan(str(f), None, None)
    assert scan["reason"] is None
    assert len(scan["anchors"]) == 3  # only the three well-formed rows


def test_too_few_anchors_says_how_many(tmp_path):
    _ecg(tmp_path, seconds=0.5)
    _seams(tmp_path)
    _runs(tmp_path, "ECG")
    _runs(tmp_path, "ACC")
    _audit(tmp_path)
    tb = _bands(tmp_path)[H10["name"]]["bands"]["timebase"]
    assert tb["status"] == "UNKNOWN" and "anchor(s)" in tb["reason"]


def test_anchors_that_span_no_time_yield_no_rate(tmp_path):
    """Every row stamped the same instant: a residual exists, a RATE cannot."""
    name = f"{BASE}_ECG.txt"
    (tmp_path / name).write_text(
        "Phone timestamp;sensor timestamp [ns];ecg\n"
        + "".join(f"2026-09-20T23:00:00.000;{ns};1\n" for ns in (0, 5_000_000, 12_000_000, 21_000_000))
    )
    _seams(tmp_path)
    _runs(tmp_path, "ECG")
    _runs(tmp_path, "ACC")
    _audit(tmp_path)
    tb = _bands(tmp_path)[H10["name"]]["bands"]["timebase"]
    assert tb["status"] == "UNKNOWN" and "span no time" in tb["reason"]


def test_median_is_the_middle_sample_odd_and_the_mean_of_two_even():
    """Pinned directly. `_median` is the whole of the ppm endpoints and of the A5 windows to come, and
    every mutation of it survived a suite that only ever observed which BRANCH fired."""
    assert si._median([3.0, 1.0, 2.0]) == 2.0
    assert si._median([4.0, 1.0, 2.0, 3.0]) == 2.5
    assert si._median([5.0]) == 5.0


def test_a_real_drift_is_measured_and_pins_the_median_windows(tmp_path):
    """A DRIFTING axis, which the flat fixtures cannot test. The ppm endpoints are a width-21 median at
    each end, so with no drift the answer is +0 whatever the window is — every mutation of the slice
    bounds survives. Under a real drift the number moves with the window, so pinning it observes the
    bounds themselves. -464 ppm for a device running 500 ppm fast: the host-minus-device residual FALLS,
    and the median-of-ends estimator under-reads the planted rate by the known end-clamp bias (§7)."""
    tb = _tb(tmp_path, dev_ppm=500.0)
    # The status moved to PASS when A5 was built; the LINE is what this test pins, and it is unchanged.
    assert tb["status"] == "PASS"
    assert "an independent clock at -464 ppm over 3 min" in tb["reason"], tb["reason"]
    # and the reason NAMES THE FILE it judged. Without this a `who = None` mutation passes every other
    # assertion here, and the band would tell a reader "`None` ... at -464 ppm".
    assert tb["reason"].startswith(f"`{BASE}_ECG.txt`"), tb["reason"]


# ── the mutation survivors: each test below FAILS on a named mutant (#3046) ──────────────────────────
def _pairs(d, pairs, name=BASE):
    """An ECG file from explicit (host_ms_offset, sensor_ns) pairs — exact control of anchors, spread,
    span and the drawn share, which the parameterised `_ecg` cannot give at a boundary."""
    rows = ["Phone timestamp;sensor timestamp [ns];timestamp [ms];ecg [uV]"]
    for ms, ns in pairs:
        t = T0 + dt.timedelta(milliseconds=ms)
        rows.append(f"{t.isoformat(timespec='milliseconds')};{ns};0;100")
    (d / f"{name}_ECG.txt").write_text("\n".join(rows) + "\n")


def _tb_pairs(d, pairs, **audit):
    _pairs(d, pairs)
    _seams(d)
    _runs(d, "ECG")
    _runs(d, "ACC")
    _audit(d, **audit)
    return _bands(d)[H10["name"]]["bands"]["timebase"]


def test_no_worn_interval_reaches_timebase_and_says_so(tmp_path):
    """Kills the four mutants of that `return`: a swapped status, a dropped status, a dropped reason.
    Nothing reached this branch before — the whole return was unexecuted."""
    tb = _tb_pairs(tmp_path, [(0, 0), (1000, 1_000_000_000)], reason="link-loss")
    assert tb["status"] == "UNKNOWN"
    assert tb["reason"] == "no worn interval, so no stretch of the axis could be judged"


def test_the_largest_primary_is_the_one_judged(tmp_path):
    """Kills `key=os.path.getsize` -> `key=None` and the dropped key. Two primaries: the LARGER carries a
    realistic axis, the smaller a DRAWN one. Judge the wrong file and the band says DRAWN."""
    _ecg(tmp_path, seconds=200)  # large, realistic
    _pairs(
        tmp_path, [(0, 0), (1000, 1_000_000), (2000, 2_000_000)], name="Polar_H10_02849638_20260920235900"
    )  # small, uniform deltas = drawn
    _seams(tmp_path)
    _runs(tmp_path, "ECG")
    _runs(tmp_path, "ACC")
    _audit(tmp_path)
    tb = _bands(tmp_path)[H10["name"]]["bands"]["timebase"]
    assert "DRAWN" not in tb["reason"], tb["reason"]


def test_exactly_three_anchors_is_ENOUGH_not_too_few(tmp_path):
    """Kills `len(anchors) < TB_MIN_ANCHORS` -> `<=`. Three is the contract's minimum, so three must
    PASS the check; the boundary is the only place the two spellings differ."""
    tb = _tb_pairs(tmp_path, [(0, 0), (1000, 1_000_000_000), (2000, 2_000_500_000)])
    assert "anchor(s)" not in tb["reason"], tb["reason"]


def test_a_spread_of_exactly_two_ms_is_INERT_not_independent(tmp_path):
    """Kills `spread <= TB_INERT_MS` -> `<`. Twice the stamp quantum is the inert BOUND, so a spread
    sitting exactly on it is still inert."""
    # residuals 0,+1,+2,+1,0 ms -> spread EXACTLY 2.00. Device deltas alternate 999/1001 ms so the modal
    # share is 0.5 and the DRAWN branch (which is checked first) does not swallow the case.
    tb = _tb_pairs(
        tmp_path, [(0, 0), (1000, 999_000_000), (2000, 1_998_000_000), (3000, 2_999_000_000), (4000, 4_000_000_000)]
    )
    assert tb["status"] == "UNKNOWN"
    assert "residual spread 2.00 ms" in tb["reason"], tb["reason"]


def test_a_span_of_exactly_one_second_is_ENOUGH_time(tmp_path):
    """Kills `span_s <= 0` -> `<= 1`. Zero is the only span that carries no time; one second carries a
    second. Residuals 0,+5,+3,+8,+4 ms keep the spread above the inert bound and the device deltas
    non-uniform, so neither earlier branch swallows the case."""
    tb = _tb_pairs(tmp_path, [(0, 0), (300, 295_000_000), (600, 597_000_000), (900, 892_000_000), (1000, 996_000_000)])
    assert "span no time" not in tb["reason"], tb["reason"]


def test_a_modal_share_of_exactly_the_threshold_is_DRAWN(tmp_path):
    """Kills `share >= TB_DRAWN_SHARE` -> `>`. 0.67 is the measured separator — real streams max 0.56,
    drawn min 0.79 — so a stream sitting exactly on it is drawn. 101 rows: 67 of the 100 device deltas
    identical, the other 33 distinct, and the host residual moves on every row so each is an anchor."""
    pairs, ns = [(0, 0)], 0
    for i in range(1, 101):
        ns += 1_000_000_000 if i <= 67 else 1_000_000_000 + i * 1_000_000
        pairs.append((i * 1000 + (i % 7), ns))
    tb = _tb_pairs(tmp_path, pairs, end="2026-09-20T23:10:00")
    assert tb["status"] == "UNKNOWN"
    assert "DRAWN (67.0 % modal delta)" in tb["reason"], tb["reason"]


def test_a_rate_exactly_at_the_refusal_bound_is_REFUSED(tmp_path):
    """Kills `abs(ppm) >= TB_MAX_PPM` -> `>`. The bound is a REFUSAL bound (Clock Contract §7), so a rate
    sitting exactly on it is refused, not admitted.

    Constructed, not searched: 22 anchors, the residual falling exactly 1050 ms per second, so with a
    width-21 median at each end the endpoints are r[10] and r[11] and the difference is exactly 1050 ms
    over a 21.000 s span -> -50000.0 ppm to the bit. The host stamp carries a two-period jitter
    `(i%3)*7 + (i%7)*11` which is ZERO at both i=0 and i=21 — so the span stays exactly 21 s while the
    DEVICE deltas take four distinct values (modal share 0.571), keeping the drawn branch from
    swallowing the case before the rate is ever computed."""
    pairs = []
    for i in range(22):
        h = 1000 * i + (i % 3) * 7 + (i % 7) * 11
        pairs.append((h, (h + 1050 * i) * 1_000_000))
    tb = _tb_pairs(tmp_path, pairs)
    assert tb["status"] == "FAIL", tb
    assert "-50000 ppm over 0 min" in tb["reason"], tb["reason"]


def test_the_ppm_scale_is_observed_at_a_rounding_edge(tmp_path):
    """Kills `* 1e6` -> `* 1000001.0`. That is a RELATIVE change of 1e-6, invisible to every assertion
    that reads an integer ppm — unless the value is placed just under a .5 boundary, where the extra
    0.04 ppm tips the rounding. Constructed at -40000.48: the baseline reports `-40000`, the mutant
    `-40001`. Deliberately BELOW the refusal bound, so the status stays UNKNOWN and the number in the
    reason is the only thing under test."""
    pairs, k = [], 40000.48 * 21.0 / 1000.0
    for i in range(22):
        h = 1000 * i + (i % 3) * 7 + (i % 7) * 11
        pairs.append((h, round((h + k * i) * 1_000_000)))
    tb = _tb_pairs(tmp_path, pairs)
    assert tb["status"] == "PASS", tb
    assert "at -40000 ppm" in tb["reason"], tb["reason"]


# ── ONE DEVICE CLOCK PER SEGMENT — night 1's FAIL, and the control that says the fix is surgical ─────
def _stepped(d, step_ms, at_min=12, minutes=24, rate=2.0, ppm=20.0):
    """A two-clock ECG whose device counter STEPS once, exactly as night 1's H10 did.

    Both segments drift at the same small `ppm` so a per-segment fit lands in the low tens; the step is
    added to every device stamp at or after `at_min`, and a SEAMS row records it where the box would.
    """
    pairs, seam_at = [], None
    n = int(minutes * 60 * rate)
    for i in range(n):
        host_ms = i * (1000.0 / rate)
        # PER-ROW DEVICE JITTER, and it is a requirement: a uniform device column scores as a DRAWN
        # axis (`_ecg`'s docstring) and the drawn gate returns BEFORE the segment split is reached.
        # Measured while writing this: without it all four new tests read `DRAWN … not a clock`.
        dev_ms = host_ms * (1.0 + ppm / 1e6) + ((i * 7919) % 211) / 1e6
        if host_ms >= at_min * 60_000:
            if seam_at is None:
                seam_at = host_ms
            dev_ms += step_ms
        pairs.append((host_ms, int(round(dev_ms * 1e6))))
    _pairs(d, pairs)
    _seam_rows(d, [(seam_at, step_ms)])
    _runs(d, "ECG")
    _runs(d, "ACC")
    # THE WORN INTERVAL MUST COVER THE FIXTURE, or the seam falls outside it and nothing splits. The
    # default `_audit` end is 23:03, three minutes after T0 — measured while writing this: with it, a
    # 24-minute fixture was judged over 3 min, the minute-12 seam was correctly excluded as unworn, and
    # all three step tests read as one clean segment. A fixture that does not reach the thing it plants.
    _audit(d, end=(T0 + dt.timedelta(minutes=minutes)).isoformat())
    return _bands(d)[H10["name"]]["bands"]["timebase"]


def test_a_recorded_clock_step_is_SEGMENTED_not_quoted_as_a_rate(tmp_path):
    """🔴 NIGHT 1's FAIL. The owner's 22:01 time-sync click left the H10 with a 2.44e8 s device step;
    one fit across it quoted −10,592,683,838 ppm and FAILED the night on rate. Both halves are fine."""
    tb = _stepped(tmp_path, step_ms=2.44e8 * 1000.0)
    assert tb["status"] != "FAIL", tb["reason"]
    assert "2 segment(s), never across a step" in tb["reason"], tb["reason"]
    assert "1 recorded clock seam(s)" in tb["reason"], tb["reason"]
    # the magnitude is reported in seconds, and NOT as ppm — a step of any size is never a rate
    assert "+2.44e+08 s" in tb["reason"], tb["reason"]
    import re as _re

    quoted = [int(m) for m in _re.findall(r"([-+]\d+) ppm", tb["reason"])]
    assert quoted and all(abs(q) < 100 for q in quoted), tb["reason"]


def test_the_step_MAGNITUDE_does_not_change_the_verdict(tmp_path):
    """A step is a step. 4 ms over the bound and 2.44e8 s land in the same place — the size decides
    nothing, which is the whole point of not treating it as a rate."""
    small = _stepped(tmp_path, step_ms=61_000.0)
    assert small["status"] != "FAIL", small["reason"]
    assert "2 segment(s), never across a step" in small["reason"], small["reason"]


def test_CONTROL_no_seam_means_ONE_segment_and_the_number_is_unchanged(tmp_path):
    """The control that makes the fix surgical: with no SEAMS rows the axis is judged exactly as before —
    one segment, no seam note, and the per-file wording the 46 pre-existing tests already pin."""
    d = tmp_path
    pairs = [(i * 500.0, int(round(i * 500.0 * 1.00002 * 1e6)) + ((i * 7919) % 211)) for i in range(2880)]
    _pairs(d, pairs)
    _seams(d)
    _runs(d, "ECG")
    _runs(d, "ACC")
    _audit(d, end=(T0 + dt.timedelta(minutes=24)).isoformat())
    tb = _bands(d)[H10["name"]]["bands"]["timebase"]
    assert "segment" not in tb["reason"], tb["reason"]
    assert "recorded clock seam" not in tb["reason"], tb["reason"]
    assert "axis is an independent clock at" in tb["reason"], tb["reason"]


def test_a_seam_OUTSIDE_the_worn_interval_does_not_split_the_axis(tmp_path):
    """A step nobody was wearing through is not this night's axis change. Keyed on the worn interval,
    like every other band — otherwise a seam from the pre-wear setup would segment a clean night."""
    d = tmp_path
    pairs = [(i * 500.0, int(round(i * 500.0 * 1.00002 * 1e6)) + ((i * 7919) % 211)) for i in range(2880)]
    _pairs(d, pairs)
    _seam_rows(d, [(-3_600_000, 2.44e11)])  # an hour before T0, i.e. before the worn interval
    _runs(d, "ECG")
    _runs(d, "ACC")
    _audit(d, end=(T0 + dt.timedelta(minutes=24)).isoformat())
    tb = _bands(d)[H10["name"]]["bands"]["timebase"]
    assert "recorded clock seam" not in tb["reason"], tb["reason"]


def test_a_segment_with_too_few_anchors_is_ANNOTATED_and_the_seam_is_still_named(tmp_path):
    """The worst-of-segments rule, and the honest shape of a thin head: a recorded step 1 s in leaves a
    segment that cannot be judged — never a silent drop of that stretch.

    🔴 THE DISPOSITION CHANGED ON 2026-10-26 AND THE PROPERTY DID NOT. This read UNKNOWN for the whole
    device until the owner's ruling of 2026-09-17 was applied here: reduced coverage annotates and a
    discontinuity refuses (CLAUDE.md §∅), so the 2 unjudgeable anchors move to `coverage` and the 24
    minutes after the step decide the band. The stretch is still named, with its count and its floor;
    what it no longer does is discard a judgeable segment. The seam itself is named in the reason of
    the segment that WAS judged, which is where a reader of the verdict looks for it."""
    # The seam lands after two anchors, so SEGMENT 1 is the thin one.
    tb = _stepped(tmp_path, step_ms=2.44e8 * 1000.0, at_min=1000.0 / 60_000.0, minutes=24)
    assert tb["status"] == "PASS", tb
    assert "segment 1/2" in tb["coverage"], tb["coverage"]
    assert "recorded clock seam" in tb["reason"], tb["reason"]


def test_an_unparseable_seam_row_splits_NOTHING(tmp_path):
    """§∅ at the reader: a row this cannot place is not a step of zero. Splitting at a guessed sample
    would be worse than not splitting — it would judge two stretches that are not the two segments."""
    d = tmp_path
    pairs = [(i * 500.0, int(round(i * 500.0 * 1.00002 * 1e6)) + ((i * 7919) % 211)) for i in range(2880)]
    _pairs(d, pairs)
    (d / f"{BASE}_ECGSEAMS.txt").write_text(
        "# stream=ecg rule=clock-seam bound_ms=60000 unit=ms basis=device-minus-host\n"
        "phone_ts;idx;device_step_ms;phone_delta_ms;residual_ms;host_offset_ms;at_rel_ms\n"
        "not-a-timestamp;9;61000.000;0;0;0;0\n"  # unparseable host stamp
        "2026-09-20T23:12:00.000;9;not-a-number;0;0;0;0\n"  # unparseable magnitude
        "2026-09-20T23:12:00.000;9\n"
    )  # short row
    _runs(d, "ECG")
    _runs(d, "ACC")
    _audit(d, end=(T0 + dt.timedelta(minutes=24)).isoformat())
    tb = _bands(d)[H10["name"]]["bands"]["timebase"]
    assert "recorded clock seam" not in tb["reason"], tb["reason"]


def test_the_seam_CAUSE_is_read_from_the_night_and_never_inferred(tmp_path):
    """The cause comes from the night's own clock record or it is absent. A magnitude is not a cause."""
    d = tmp_path
    (d / "CLOCKSYNC.csv").write_text("at;event\n2026-09-20T23:12:00;resynced\n")
    tb = _stepped(d, step_ms=2.44e8 * 1000.0)
    # The SEPARATOR is part of the sentence: the cause is joined onto the seam count with "; ", the
    # same joint the no-cause arm uses. Asserting the cause alone left `'; ' + cause` mutable.
    assert "; `CLOCKSYNC.csv` records a clock event this night;" in tb["reason"], tb["reason"]


def test_an_UNREADABLE_clock_record_names_no_cause_rather_than_guessing_one(tmp_path):
    """A directory where `CLOCKSYNC.csv` cannot be opened must report "no cause recorded" — the reader
    moves to the next record and, finding none, says so. It never promotes the step into its own cause."""
    d = tmp_path
    (d / "CLOCKSYNC.csv").mkdir()  # a directory at that name: open() raises OSError, not ValueError
    (d / STAMPED_CLOCK).mkdir()
    tb = _stepped(d, step_ms=2.44e8 * 1000.0)
    assert "no cause recorded this night" in tb["reason"], tb["reason"]


def test_a_seam_at_the_very_FIRST_anchor_and_one_after_the_LAST_leave_no_empty_segment(tmp_path):
    """The two boundary cases of the split walk: a seam at or before anchor 0 opens no leading segment,
    and a seam past the last anchor closes none. Both must yield ONE real segment, never an empty one —
    an empty segment would be judged as "0 anchors, under 3" and report a shortfall that is an artifact."""
    d = tmp_path
    pairs = [(i * 500.0, int(round(i * 500.0 * 1.00002 * 1e6)) + ((i * 7919) % 211)) for i in range(2880)]
    _pairs(d, pairs)
    last_ms = 2879 * 500.0
    _seam_rows(d, [(0.0, 61_000.0), (last_ms + 1000.0, 61_000.0)])
    _runs(d, "ECG")
    _runs(d, "ACC")
    _audit(d, end=(T0 + dt.timedelta(minutes=25)).isoformat())
    tb = _bands(d)[H10["name"]]["bands"]["timebase"]
    assert "2 recorded clock seam(s)" in tb["reason"], tb["reason"]
    assert "judged in 1 segment(s)" in tb["reason"], tb["reason"]
    assert tb["status"] != "FAIL", tb["reason"]


def test_a_READABLE_clock_record_with_no_event_names_no_cause(tmp_path):
    """Distinct from the unreadable case: both records open fine and neither mentions a clock event, so
    the loop exhausts and the reader says "no cause recorded" — it does not fall back to the magnitude."""
    d = tmp_path
    (d / "CLOCKSYNC.csv").write_text("at;event\n2026-09-20T23:12:00;battery\n")
    (d / STAMPED_CLOCK).write_text("at;event\n2026-09-20T23:13:00;nothing here\n")
    tb = _stepped(d, step_ms=2.44e8 * 1000.0)
    assert "no cause recorded this night" in tb["reason"], tb["reason"]


def _stepped_twice(d, step_ms, at1_min, at2_min, minutes=24, rate=2.0, ppm=20.0):
    """`_stepped` with TWO seams, which no fixture had. Same per-row device jitter, for the same
    reason: a uniform device column scores as a DRAWN axis and returns before the split is reached."""
    pairs, seam1, seam2 = [], None, None
    n = int(minutes * 60 * rate)
    for i in range(n):
        host_ms = i * (1000.0 / rate)
        dev_ms = host_ms * (1.0 + ppm / 1e6) + ((i * 7919) % 211) / 1e6
        if host_ms >= at1_min * 60_000:
            if seam1 is None:
                seam1 = host_ms
            dev_ms += step_ms
        if host_ms >= at2_min * 60_000:
            if seam2 is None:
                seam2 = host_ms
            dev_ms += step_ms
        pairs.append((host_ms, int(round(dev_ms * 1e6))))
    _pairs(d, pairs)
    _seam_rows(d, [(seam1, step_ms), (seam2, step_ms)])
    _runs(d, "ECG")
    _runs(d, "ACC")
    _audit(d, end=(T0 + dt.timedelta(minutes=minutes)).isoformat())
    return _bands(d)[H10["name"]]["bands"]["timebase"]


def test_TWO_seams_make_THREE_segments_and_the_boundary_walk_consumes_them_ONE_at_a_time(tmp_path):
    """The seam split's own boundary arithmetic, which nothing observed.

    `cur, bi = [], bi + 1` advances PAST ONE recorded bound per crossing. With a single seam the
    mutant `bi + 2` is indistinguishable — both land at or past `len(bounds)`, so both produce two
    segments — and every fixture here used exactly one seam. It takes TWO to separate them: the
    mutant consumes both bounds on the first crossing and the third stretch is never opened, so a
    night with two recorded steps is judged as two segments instead of three and the middle stretch
    is silently merged into its neighbour.
    """
    tb = _stepped_twice(tmp_path, step_ms=2.44e8 * 1000.0, at1_min=8, at2_min=16)
    assert "/3" in tb["reason"], tb["reason"]
    assert "2 recorded clock seam(s)" in tb["reason"], tb["reason"]
    # THREE more mutants die on this one string, because all three segments tie on rank and `>` keeps
    # the FIRST: the segment counter must start at 1 (not 0, not 2) and the tie-break must be strict.
    # `>=` would report the LAST segment instead, i.e. "segment 3/3".
    assert "segment 1/3" in tb["reason"], tb["reason"]


def test_the_WORST_segment_decides_and_an_UNKNOWN_one_FIRST_does_not_win(tmp_path):
    """The worst-of-segments rule, in the order that can actually get it wrong.

    `rank = {"FAIL": 2, "UNKNOWN": 1, "PASS": 0}` with `>` keeps the FIRST segment on a tie. So the
    case that separates a correct ranking from a broken one is an UNKNOWN segment BEFORE a FAIL one:
    every existing fixture had a single status, or the worse one first, and none of them look at
    `rank` hard enough to notice it changing.

    Segment 1 is UNKNOWN by anchor count (2 < TB_MIN_ANCHORS = 3); segment 2 is FAIL by rate. This
    one assertion kills three mutants at once — the two `"FAIL"` key re-spellings, which make
    `rank[out["status"]]` raise KeyError the moment any segment is FAIL, and `"UNKNOWN": 1 → 2`,
    which ties UNKNOWN with FAIL so the earlier UNKNOWN wins and the night stops reporting its own
    rate failure.
    """
    d = tmp_path
    rate, minutes = 2.0, 24
    seam_at = 1000.0  # after only 2 anchors at 500 ms spacing → segment 1 is under TB_MIN_ANCHORS
    step_ms = 2.44e8 * 1000.0
    pairs = []
    n = int(minutes * 60 * rate)
    for i in range(n):
        host_ms = i * (1000.0 / rate)
        # segment 2 drifts far past TB_MAX_PPM (50 000) so it is a rate FAIL, not an independent clock
        ppm = 20.0 if host_ms < seam_at else 200_000.0
        dev_ms = host_ms * (1.0 + ppm / 1e6) + ((i * 7919) % 211) / 1e6
        if host_ms >= seam_at:
            dev_ms += step_ms
        pairs.append((host_ms, int(round(dev_ms * 1e6))))
    _pairs(d, pairs)
    _seam_rows(d, [(seam_at, step_ms)])
    _runs(d, "ECG")
    _runs(d, "ACC")
    _audit(d, end=(T0 + dt.timedelta(minutes=minutes)).isoformat())
    tb = _bands(d)[H10["name"]]["bands"]["timebase"]
    assert tb["status"] == "FAIL", (tb["status"], tb["reason"])
    assert "ppm" in tb["reason"], tb["reason"]


def test_the_seam_NOTE_says_how_many_where_and_that_no_cause_was_recorded(tmp_path):
    """The seam note is the operator-facing half of the split, and nothing pinned its wording.

    It is built from three pieces — the count and largest step, the cause clause, and the segment
    count — and each piece carried a live mutant: the `""` initialiser (to `None`, which renders the
    literal "None" into the reason, and to a marker string), and both arms of the cause conditional.
    A night with seams but no recorded cause exercises the no-cause arm; the cause arm is pinned by
    the existing `test_the_seam_CAUSE_is_read_from_the_night_and_never_inferred`.
    """
    tb = _stepped_twice(tmp_path, step_ms=2.44e8 * 1000.0, at1_min=8, at2_min=16)
    r = tb["reason"]
    assert "2 recorded clock seam(s), largest " in r, r
    assert "; no cause recorded this night" in r, r
    assert "the axis is judged in 3 segment(s), never across a step" in r, r
    assert "None" not in r, r  # the `""` initialiser must not render as the word None
    assert "XX" not in r, r  # nor as a marker


def test_a_night_with_NO_seam_carries_no_seam_note_at_all(tmp_path):
    """The other arm of the same initialiser: with no seams the note stays empty and appends nothing.
    `seam_note = None` would concatenate the literal "None" onto every reason on a clean night."""
    d = tmp_path
    pairs = [(i * 500.0, int(round(i * 500.0 * 1.00002 * 1e6)) + ((i * 7919) % 211)) for i in range(2880)]
    _pairs(d, pairs)
    _seams(d)
    _runs(d, "ECG")
    _runs(d, "ACC")
    _audit(d, end=(T0 + dt.timedelta(minutes=24)).isoformat())
    r = _bands(d)[H10["name"]]["bands"]["timebase"]["reason"]
    assert "None" not in r, r
    assert "XX" not in r, r
    assert "recorded clock seam" not in r, r


def test_TWO_segments_are_still_tagged_by_number(tmp_path):
    """`if len(segs) > 1` is the threshold at which the tag gains its segment number. `> 2` leaves a
    two-segment night reporting a bare device tag, so the reader cannot tell which side of the step
    the verdict came from — the whole point of judging the segments separately."""
    tb = _stepped(tmp_path, step_ms=2.44e8 * 1000.0, at_min=12, minutes=24)
    assert "segment 1/2" in tb["reason"] or "segment 2/2" in tb["reason"], tb["reason"]


def test_a_segment_under_the_anchor_floor_NAMES_the_count_and_the_floor(tmp_path):
    """A dropped reason (to None, or to no argument at all) leaves the status intact, so a status-only
    assertion cannot see it. The sentence is the whole product here: "which segment, how many anchors,
    under what floor". Since 2026-10-26 a thin segment beside a judgeable one carries that sentence in
    `coverage` rather than in the band reason, and the words are deliberately the ranking branch's own
    so this assertion reads the same text through either channel."""
    # The seam lands after two anchors, so SEGMENT 1 is the thin one.
    tb = _stepped(tmp_path, step_ms=2.44e8 * 1000.0, at_min=1000.0 / 60_000.0, minutes=24)
    assert tb["status"] == "PASS", tb
    assert "anchor(s) — under 3" in tb["coverage"], tb["coverage"]


# ── the seam sidecar READER, row by row (#3095's `recorded_seams`) ──────────────────────────────────
#
# Every test below plants ONE malformed or boundary row beside a REAL seam and asserts the real seam
# still splits the axis. That shape is deliberate: each of these rows is skipped by a `continue`, and a
# `continue` mutated to `break` is invisible unless something the reader has not reached yet still has
# to be found. A fixture whose only row is the bad one proves nothing about either.

SEAM_HDR = [
    "# stream=ecg rule=clock-seam bound_ms=60000 unit=ms basis=device-minus-host",
    "phone_ts;idx;device_step_ms;phone_delta_ms;residual_ms;host_offset_ms;at_rel_ms",
]


def _raw_seams(d, lines, name=BASE, stream="ECG"):
    """A SEAMS sidecar written line-for-line, for rows `_seam_rows` cannot express."""
    (d / f"{name}_{stream}SEAMS.txt").write_text("\n".join(lines) + "\n")


def _seam_row(ms, step):
    t = T0 + dt.timedelta(milliseconds=ms)
    return (
        f"{t.strftime('%Y-%m-%dT%H:%M:%S.')}{t.microsecond // 1000:03d};999999;{step:.3f};0.000;{step:.3f};0.000;0.000"
    )


def _split_night(d, lines, minutes=24, at_min=12, step_ms=2.44e8 * 1000.0, rate=2.0, ppm=20.0):
    """`_stepped`'s stream with a HAND-WRITTEN sidecar: the device steps at `at_min` either way, so
    whether the axis splits is decided by the sidecar rows alone."""
    pairs = []
    for i in range(int(minutes * 60 * rate)):
        host_ms = i * (1000.0 / rate)
        dev_ms = host_ms * (1.0 + ppm / 1e6) + ((i * 7919) % 211) / 1e6
        if host_ms >= at_min * 60_000:
            dev_ms += step_ms
        pairs.append((host_ms, int(round(dev_ms * 1e6))))
    _pairs(d, pairs)
    _raw_seams(d, lines)
    _runs(d, "ECG")
    _runs(d, "ACC")
    _audit(d, end=(T0 + dt.timedelta(minutes=minutes)).isoformat())
    return _bands(d)[H10["name"]]["bands"]["timebase"]


def test_a_seam_row_carrying_EXACTLY_the_three_joined_columns_is_read(tmp_path):
    """`len(cells) < 3` is a MINIMUM, and three cells is the smallest complete row — `phone_ts`, `idx`
    and `device_step_ms` are the only columns the reader touches. Every fixture wrote the writer's full
    seven, so `< 3` could be `<= 3` or `< 4` and nothing noticed: the reader would have started
    discarding complete rows the moment the writer trimmed a column."""
    t = T0 + dt.timedelta(minutes=12)
    tb = _split_night(tmp_path, SEAM_HDR + [f"{t.isoformat(timespec='milliseconds')};999999;244000000.000"])
    assert "1 recorded clock seam(s)" in tb["reason"], tb["reason"]
    assert "2 segment(s)" in tb["reason"], tb["reason"]


def test_a_SHORT_seam_row_skips_ITSELF_and_the_real_seam_after_it_is_still_read(tmp_path):
    """`continue` -> `break` on the short-row guard: the reader would stop at the first truncated line
    and silently drop every seam written after it. A torn sidecar is exactly where that happens."""
    tb = _split_night(tmp_path, SEAM_HDR + ["2026-09-20T23:05:00.000;999999", _seam_row(12 * 60_000, 2.44e8 * 1000.0)])
    assert "1 recorded clock seam(s)" in tb["reason"], tb["reason"]
    assert "2 segment(s)" in tb["reason"], tb["reason"]


def test_an_UNPARSEABLE_seam_row_skips_ITSELF_and_the_real_seam_after_it_is_still_read(tmp_path):
    """The same for the `ValueError` guard: a row whose stamp or step will not parse is one seam this
    reader cannot place, never a reason to stop placing the others."""
    tb = _split_night(
        tmp_path, SEAM_HDR + ["not-a-stamp;999999;nonsense;0;0;0;0", _seam_row(12 * 60_000, 2.44e8 * 1000.0)]
    )
    assert "1 recorded clock seam(s)" in tb["reason"], tb["reason"]
    assert "2 segment(s)" in tb["reason"], tb["reason"]


def test_a_seam_recorded_exactly_AT_the_worn_END_is_inside_the_interval(tmp_path):
    """`host > end` is an EXCLUSION bound, so a seam stamped exactly at the worn end is worn. `>=`
    drops it — and the doff instant is precisely when a clock event is likely (the box stops, the
    phone syncs), so the off-by-one lands on the population it matters most for."""
    tb = _split_night(tmp_path, SEAM_HDR + [_seam_row(24 * 60_000, 2.44e8 * 1000.0)], at_min=12)
    assert "1 recorded clock seam(s)" in tb["reason"], tb["reason"]


def test_a_seam_recorded_BEFORE_the_worn_start_skips_ITSELF_and_the_worn_one_is_still_read(tmp_path):
    """`continue` -> `break` on the worn-interval guard. A seam from before the strap went on is the
    common case — the box is running, the night has not started — so a `break` here would discard
    every real seam on a night that began with one."""
    tb = _split_night(tmp_path, SEAM_HDR + [_seam_row(-60_000, 1000.0), _seam_row(12 * 60_000, 2.44e8 * 1000.0)])
    assert "1 recorded clock seam(s)" in tb["reason"], tb["reason"]
    assert "2 segment(s)" in tb["reason"], tb["reason"]


def test_a_seam_sidecar_with_UNDECODABLE_BYTES_still_splits_the_axis(tmp_path):
    """`errors="replace"` is load-bearing and nothing observed it. The decode happens while ITERATING,
    not at `open`, so the `except OSError` around the open cannot catch a `UnicodeDecodeError` — strict
    decoding would take down the whole night verdict for one bad byte in a sidecar comment."""
    good = _seam_row(12 * 60_000, 2.44e8 * 1000.0)
    blob = ("\n".join(SEAM_HDR) + "\n").encode() + b"# note: \xff\xfe not utf-8\n" + good.encode() + b"\n"
    pairs = []
    for i in range(2880):
        host_ms = i * 500.0
        dev_ms = host_ms * 1.00002 + ((i * 7919) % 211) / 1e6 + (2.44e8 * 1000.0 if host_ms >= 720_000 else 0.0)
        pairs.append((host_ms, int(round(dev_ms * 1e6))))
    _pairs(tmp_path, pairs)
    (tmp_path / f"{BASE}_ECGSEAMS.txt").write_bytes(blob)
    _runs(tmp_path, "ECG")
    _runs(tmp_path, "ACC")
    _audit(tmp_path, end=(T0 + dt.timedelta(minutes=24)).isoformat())
    tb = _bands(tmp_path)[H10["name"]]["bands"]["timebase"]
    assert "1 recorded clock seam(s)" in tb["reason"], tb["reason"]
    assert "2 segment(s)" in tb["reason"], tb["reason"]


def test_a_NON_FINITE_seam_step_is_ABSENT_and_the_real_seam_still_ranks(tmp_path):
    """`float()` accepts "nan", so the `ValueError` guard above lets a non-finite step through as a
    float. `max(..., key=abs)` loses every comparison against a NaN, so one bad row made a real
    2.44e8 s step render as "largest +nan s" — a number for a step nobody measured (§∅).

    The seam ITSELF still splits the axis: the split keys on `host_ms`, which this row carries and
    which parsed. Only the magnitude goes absent, and the sentence says how many carry no number.
    """
    tb = _split_night(
        tmp_path,
        SEAM_HDR + [_seam_row(6 * 60_000, float("nan")), _seam_row(12 * 60_000, 2.44e8 * 1000.0)],
    )
    r = tb["reason"]
    assert "2 recorded clock seam(s), largest +2.44e+08 s" in r, r
    assert "over 1 with a step, 1 without (non-finite)" in r, r
    assert "nan" not in r, r
    assert "the axis is judged in 3 segment(s), never across a step" in r, r


def test_EVERY_non_finite_word_float_accepts_is_read_as_absent(tmp_path):
    """`math.isfinite` covers three words, and a guard written as `step_ms != step_ms` (the NaN
    identity trick) or `math.isnan` passes both infinities straight through. An infinite step then
    WINS the `abs` ranking and renders as "largest +inf s"."""
    for word in ("nan", "inf", "-inf"):
        d = tmp_path / word.replace("-", "neg")
        d.mkdir()
        tb = _split_night(
            d,
            SEAM_HDR + [_seam_row(6 * 60_000, float(word)), _seam_row(12 * 60_000, 2.44e8 * 1000.0)],
        )
        r = tb["reason"]
        assert "over 1 with a step, 1 without (non-finite)" in r, (word, r)
        assert "largest +2.44e+08 s" in r, (word, r)
        assert "+inf s" not in r and "-inf s" not in r and "nan s" not in r, (word, r)


def test_a_MEASURED_seam_carries_NO_REASON_and_the_absent_one_carries_ITS_OWN(tmp_path):
    """§∅ in both directions, read row by row. The reason field NAMES AN ABSENCE, so a row that has a
    step must carry `None` there: an empty string is a reason nobody gave, and no reader can tell it
    from one this writer failed to record. The rendered sentence cannot see this, because it quotes the
    reasons of the rows with no step and never looks at the others.
    """
    _raw_seams(tmp_path, SEAM_HDR + [_seam_row(6 * 60_000, 244.0), _seam_row(12 * 60_000, float("nan"))])
    rows = si.recorded_seams(str(tmp_path / f"{BASE}_ECG.txt"), None, None)
    assert [r["step_ms"] for r in rows] == [244.0, None], rows
    assert rows[0]["step_reason"] is None, rows[0]
    assert rows[1]["step_reason"] == si.SEAM_STEP_NOT_FINITE, rows[1]


def test_a_night_whose_ONLY_seam_carries_no_measured_step_SAYS_so(tmp_path):
    """The other arm: with every step absent there is nothing to rank, so the note names the absence
    instead of a magnitude. `max()` over the empty list raises `ValueError`, which the poller catches
    as no verdict for the whole night — a torn sidecar would cost the night its assessment.

    This fixture is the one exception to the shape above: the `else` arm is reachable only when NO
    seam carries a step, so a real seam beside the bad row would hide it.
    """
    tb = _split_night(tmp_path, SEAM_HDR + [_seam_row(12 * 60_000, float("nan"))])
    r = tb["reason"]
    assert "1 recorded clock seam(s), no step recorded on any of them (non-finite)" in r, r
    assert "the axis is judged in 2 segment(s), never across a step" in r, r


# ── the cause reader (#3095's `_seam_cause`) ────────────────────────────────────────────────────────
# The box-wide host clock log, named exactly as `capture.py` writes it: `Tepna_<stamp>_CLOCK.csv`, the
# `CLOCK` tag of `writers.BOX_WIDE_SIDECAR_TAGS`. These tests planted a bare `CLOCK.csv` until
# 2026-11-05, which is a name no version of the box ever wrote.
STAMPED_CLOCK = "Tepna_20260920231200_CLOCK.csv"


def test_each_of_the_THREE_clock_event_words_names_the_cause_on_its_own(tmp_path):
    """The guard is three ORs, and a night records ONE of the three words, not all three. Swapping any
    `or` for an `and` leaves a record that names a real clock event reading as no cause recorded —
    which the operator cannot tell from a night whose box wrote nothing. `resynced` was the only word
    any fixture carried, and it happens to contain `synced`, so it alone cannot separate the arms."""
    for word in ("resync", "synced", "offline"):
        d = tmp_path / word
        d.mkdir()
        (d / "CLOCKSYNC.csv").write_text(f"at;event\n2026-09-20T23:12:00;{word}\n")
        tb = _stepped(d, step_ms=2.44e8 * 1000.0)
        assert "; `CLOCKSYNC.csv` records a clock event this night;" in tb["reason"], (word, tb["reason"])


def test_an_unreadable_FIRST_clock_record_falls_through_to_the_SECOND(tmp_path):
    """`continue` -> `break` in the `except OSError`: the fallback to the host clock log exists
    precisely for the night whose `CLOCKSYNC.csv` cannot be opened. A `break` makes the second record
    dead code while the existing both-unreadable test stays green, because that one reaches no cause
    either way.

    The verdict quotes the SHAPE rather than this file's name, because the stamp names a capture
    session and a night holds one such file per session."""
    (tmp_path / "CLOCKSYNC.csv").mkdir()  # OSError on open, not ValueError
    (tmp_path / STAMPED_CLOCK).write_text("at;event\n2026-09-20T23:12:00;offline\n")
    tb = _stepped(tmp_path, step_ms=2.44e8 * 1000.0)
    assert "; `*_CLOCK.csv` records a clock event this night;" in tb["reason"], tb["reason"]


def test_the_cause_reader_looks_for_the_name_the_WRITER_ACTUALLY_PRODUCES(tmp_path):
    """🔴 THE READER NAMED A FILE NOTHING WRITES. Its second record was a bare `CLOCK.csv`, and the
    host clock log is BOX-WIDE and STAMPED: `Tepna_<stamp>_CLOCK.csv`. Measured on the box 2026-11-04:
    0 files of the bare name against 1123 `*_CLOCK.csv`, and `git log -S` finds no commit that ever
    wrote the bare one. So the fallback was unreachable on every real night, and the three tests above
    passed on a file shape no box produces.

    Same class as the RTCLOG tag mismatch in `test_nightqc.py`: the reader's filename expectation did
    not match the writer's output, and no test compared the two. This test is that comparison, so the
    two cannot drift apart again."""
    # The writer's side, read FROM THE WRITER. `sidecar_note_text` generates its template from that
    # same tag list, and the box drops the note into every night folder.
    assert si.SEAM_CAUSE_FIXED_NAME == _writers.CLOCKSYNC_NAME
    assert "CLOCK" in _writers.BOX_WIDE_SIDECAR_TAGS
    assert "#   CLOCK: Tepna_<YYYYMMDDHHMMSS>_CLOCK.csv\n" in _writers.sidecar_note_text()
    # So a box-wide CLOCK file carries the suffix the reader looks for, and the bare name carries none
    # of it — one `endswith` apart, which is the whole defect.
    assert STAMPED_CLOCK.endswith(si.SEAM_CAUSE_STAMPED_SUFFIX)
    assert not "CLOCK.csv".endswith(si.SEAM_CAUSE_STAMPED_SUFFIX)
    # And the reader reaches that file by LISTING the night, never by naming it.
    (tmp_path / STAMPED_CLOCK).write_text("at;event\n2026-09-20T23:12:00;resync\n")
    assert [lbl for _p, lbl in si._seam_cause_records(str(tmp_path))] == [
        si.SEAM_CAUSE_FIXED_NAME,
        "*" + si.SEAM_CAUSE_STAMPED_SUFFIX,
    ]


def test_a_SECOND_stamped_clock_record_is_read_when_the_first_names_no_event(tmp_path):
    """One night holds one box-wide CLOCK file per capture SESSION, so a `break` or a `return None` in
    place of the record loop's fall-through would stop at whichever session wrote nothing. Both files
    open here, so the unreadable-record test above cannot stand in for this one."""
    d = tmp_path
    (d / STAMPED_CLOCK).write_text("at;event\n2026-09-20T23:12:00;battery\n")
    (d / "Tepna_20260921040000_CLOCK.csv").write_text("at;event\n2026-09-21T04:00:00;offline\n")
    tb = _stepped(d, step_ms=2.44e8 * 1000.0)
    assert "; `*_CLOCK.csv` records a clock event this night;" in tb["reason"], tb["reason"]


def test_a_night_that_cannot_be_LISTED_still_tries_the_fixed_name_and_names_no_cause(tmp_path):
    """`os.listdir` raises on a night folder that is gone or unreadable, and the stamped records can
    only be found by listing. The fixed name needs no listing, so it survives that failure — a `return
    []` there would drop it, and `open` reports its own failure anyway."""
    gone = str(tmp_path / "no-such-night")
    assert si._seam_cause_records(gone) == [(os.path.join(gone, si.SEAM_CAUSE_FIXED_NAME), si.SEAM_CAUSE_FIXED_NAME)]
    assert si._seam_cause(gone) is None


def test_a_RADIOCLOCK_sidecar_is_NOT_read_as_a_host_clock_record(tmp_path):
    """The suffix boundary, stated as a control. `<stamp>_<DEVICE>_RADIOCLOCK.csv` records a DEVICE's
    RTC watched against the host, so it never says what disciplined the BOX's clock. Widening the
    suffix to `CLOCK.csv` would pull every one of them in, with their own vocabulary."""
    d = tmp_path
    (d / "20260920231200_AA-BB_RADIOCLOCK.csv").write_text("at;event\n2026-09-20T23:12:00;resync\n")
    assert [lbl for _p, lbl in si._seam_cause_records(str(d))] == [si.SEAM_CAUSE_FIXED_NAME]
    tb = _stepped(d, step_ms=2.44e8 * 1000.0)
    assert "no cause recorded this night" in tb["reason"], tb["reason"]


def test_a_clock_record_with_UNDECODABLE_BYTES_still_names_its_cause(tmp_path):
    """The `_seam_cause` half of the same `errors="replace"` claim: one bad byte in the night's clock
    log must not raise out of a verdict. Strict decoding raises `UnicodeDecodeError` mid-iteration,
    which `except OSError` does not catch."""
    (tmp_path / "CLOCKSYNC.csv").write_bytes(
        b"at;event\n2026-09-20T23:11:00;\xff\xfe junk\n2026-09-20T23:12:00;resync\n"
    )
    tb = _stepped(tmp_path, step_ms=2.44e8 * 1000.0)
    assert "; `CLOCKSYNC.csv` records a clock event this night;" in tb["reason"], tb["reason"]


def test_BOTH_sidecar_readers_declare_their_encoding_and_never_inherit_the_hosts_locale(tmp_path):
    """`encoding="utf-8"` is a claim about the BOX, and it cannot be tested in process.

    The capture host writes UTF-8; this machine reads UTF-8; so `open(..., encoding=None)` behaves
    identically here and both readers' `encoding=` argument survived every test. It is not decoration:
    the daemon runs under a systemd unit whose locale is whatever the unit file says, and `C` gives
    ASCII. With `errors="replace"` already in place an ASCII decode does not raise — it silently
    replaces every non-ASCII byte, which is the §∅ shape (a value manufactured where one was absent)
    rather than a crash anyone would notice.

    CPython resolves the default encoding in C, so no in-process patch reaches it. `-X
    warn_default_encoding` is the supported lever: it makes every `open()` that leaves `encoding`
    unset — or explicitly `None` — raise `EncodingWarning` as an error. The assertion is therefore on
    the CALL, not on a decoded byte, and it holds on a UTF-8 machine and a C-locale one alike.
    """
    import subprocess
    import sys

    d = tmp_path
    (d / "CLOCKSYNC.csv").write_text("at;event\n2026-09-20T23:12:00;resync\n")
    _raw_seams(d, SEAM_HDR + [_seam_row(12 * 60_000, 2.44e8 * 1000.0)])
    # IN-PROCESS FIRST, and it is not redundant: mutmut selects which tests to run for a mutant from
    # COVERAGE, and a subprocess is invisible to the tracer. Without these two calls the test never
    # runs against the very mutants it kills, and all four `encoding=` survivors read as unkillable.
    assert len(si.recorded_seams(str(d / f"{BASE}_ECG.txt"), None, None)) == 1
    assert si._seam_cause(str(d))
    src = (
        "import solid_night_inputs as si\n"
        f"seams = si.recorded_seams({str(d / f'{BASE}_ECG.txt')!r}, None, None)\n"
        f"cause = si._seam_cause({str(d)!r})\n"
        "assert len(seams) == 1, seams\n"
        "assert cause and 'CLOCKSYNC.csv' in cause, cause\n"
    )
    r = subprocess.run(
        [sys.executable, "-X", "warn_default_encoding", "-W", "error::EncodingWarning", "-c", src],
        capture_output=True,
        text=True,
        cwd=str(si.__file__).rsplit("/", 1)[0],
    )
    assert r.returncode == 0, r.stderr


def test_the_residual_is_measured_about_THIS_segments_first_anchor_and_keeps_its_precision(tmp_path):
    """The re-origin family, and the one property that separates its members from the arithmetic.

    `r0 = seg[0][0] - seg[0][1]` and `res = [((h - seg[0][0]) / 1000.0, (h - d) - r0) …]` are full of
    index and sign mutations that cancel: a CONSTANT added to every residual leaves `spread`,
    `span_s` and `ppm` untouched, because all three read only differences. Most of those mutants are
    therefore equivalent and are recorded as such in `tools/mutate-equivalence.json`.

    TWO ARE NOT, and the difference is IEEE754, not algebra. `(h - d) + r0` and `r0 = seg[0][0] +
    seg[0][1]` do not add a constant to a small number — they ADD two wall-clock-magnitude numbers,
    so the residual is carried at ≈3.6e12 instead of ≈0 and its ULP grows from nothing to 4.9e-4 ms.
    Measured over 40,000 random segments at the shipped 1.79e12 magnitude, that reaches the reported
    `.2f` in 21 and 1 of them. A ledger entry claiming "no distinguishing input" would be false.

    So here is one, and it is stable rather than lucky: the constants below were searched once on the
    integer-nanosecond grid `_pairs` actually writes, and re-checked at all 105 quarter-hour UTC
    offsets — `datetime.timestamp()` shifts the host epoch by whole minutes, which never leaves the
    binade, so the rounding grid does not move with the machine's timezone. Full precision the night
    spreads 1.8948974609375 ms and reports `1.89`; re-origined it is 1.895 and reports `1.90`.

    Re-derive with: for eps_ns in range(400000) — take the first where the two renderings differ and
    the spread is still under TB_INERT_MS.
    """
    D0_NS = 900_000_000_000_000_000  # a device counter with a large arbitrary epoch, which is what
    EPS_NS = 17424  # `r0` exists to remove — and what makes the two mutants visible
    pairs = [(i * 1000.0, D0_NS + i * 1_000_000_000 - ((i % 7) * 310_000 + EPS_NS * (i % 3))) for i in range(24)]
    _pairs(tmp_path, pairs)
    _seams(tmp_path)
    _runs(tmp_path, "ECG")
    _runs(tmp_path, "ACC")
    _audit(tmp_path, end=(T0 + dt.timedelta(seconds=24)).isoformat())
    tb = _bands(tmp_path)[H10["name"]]["bands"]["timebase"]
    assert "residual spread 1.89 ms" in tb["reason"], tb["reason"]


# ── the UNIT CONVERSIONS inside the reasons, which every earlier assertion rounded away ────────────
#
# Three divisors turn a stored quantity into the one the operator reads: `step_ms / 1000.0` (ms -> s,
# rendered `:+.3g`) and `span_s / 60` (s -> min, rendered `:.0f`, twice). Every existing fixture sits
# where a 1-in-1000 change in the divisor is invisible AFTER rounding — a 2.44e8 s step reads
# `+2.44e+08` either way, and a 24-minute night reads `24` whether divided by 60 or 61. So the
# divisors were mutable with the suite green. These three nights are chosen so the rounding cannot
# hide it: a step of exactly 1 s, and a span of exactly 61 minutes.


def test_the_seam_STEP_is_rendered_in_SECONDS_at_a_magnitude_rounding_cannot_hide(tmp_path):
    """`worst['step_ms'] / 1000.0` -> `/ 1001.0` is a 1e-3 relative change, and `:+.3g` swallows it at
    2.44e8. At exactly 1000 ms it does not: 1 s against 0.999 s."""
    tb = _split_night(tmp_path, SEAM_HDR + [_seam_row(12 * 60_000, 1000.0)], step_ms=1000.0)
    assert "largest +1 s" in tb["reason"], tb["reason"]


def _long_night(d, minutes, dev_ppm):
    """A night whose anchors span EXACTLY `minutes`, one per minute, with per-row device jitter so the
    axis is not read as DRAWN. 61 minutes is the point: 3660/60 = 61 and 3660/61 = 60, so the two
    divisors disagree in the rendered integer."""
    pairs = []
    for i in range(minutes + 1):
        h = 60_000.0 * i
        dev = h * (1.0 + dev_ppm / 1e6) + ((i * 7919) % 211) / 1000.0
        pairs.append((h, int(round(dev * 1e6))))
    _pairs(d, pairs)
    _seams(d)
    _runs(d, "ECG")
    _runs(d, "ACC")
    _audit(d, end=(T0 + dt.timedelta(minutes=minutes)).isoformat())
    return _bands(d)[H10["name"]]["bands"]["timebase"]


def test_an_UNKNOWN_rate_names_the_span_in_MINUTES(tmp_path):
    """`span_s / 60` -> `/ 61` in the independent-clock reason: 61 min becomes 60, and the operator is
    told the axis was judged over a minute less than it was."""
    tb = _long_night(tmp_path, minutes=61, dev_ppm=-166.7)
    assert tb["status"] == "PASS", tb["reason"]
    assert "ppm over 61 min" in tb["reason"], tb["reason"]


def test_an_IMPLAUSIBLE_rate_names_the_span_in_MINUTES_too(tmp_path):
    """The same divisor on the FAIL arm — a separate line, and mutmut mutates each one. The span is
    what makes a rate quotable at all (CLAUDE.md §7: never quote `ppm` without anchor count and span),
    so the arm that REFUSES needs it right at least as much as the one that reports."""
    tb = _long_night(tmp_path, minutes=61, dev_ppm=200000.0)
    assert tb["status"] == "FAIL", tb["reason"]
    assert "ppm over 61 min" in tb["reason"], tb["reason"]


# ── §2 rule 2 · A ZONED STAMP IS LEGAL, AND COSTS THE WHOLE NIGHT'S VERDICT ─────────────────────────
# `recorded_seams` and `residual_scan` parsed the host stamp with `datetime.fromisoformat(cell)`, which
# returns an AWARE datetime for `...+02:00` and a naive one otherwise. Comparing either against the naive
# worn-interval bounds raises `TypeError: can't compare offset-naive and offset-aware datetimes`, and
# TypeError is not the `ValueError` the `except` beside it catches — so it escaped both readers, the
# solid-night poller caught it ("one night's verdict must not stop the poller"), and the night was left
# with NO verdict at all, which §3.1 reads as unassessed. One zoned row, one unassessed night.
#
# ⚠️ WHY NO EXISTING TEST CAUGHT IT: every `residual_scan` call in this file passes `start=None`, which
# short-circuits the comparison the TypeError lives in. The zone was never the missing ingredient on its
# own — the WORN INTERVAL was. Both are supplied below.
#
# Clock Contract §2 rule 2: the zone is authoritative for the offset, and `tMs` is the components AS
# WRITTEN — so a zoned stamp must land on the same floating time as its zoneless twin, not one shifted by
# the offset. Both readers now call `nights_index.parse_host_stamp`, which already got this right for the
# hours-precision readers and keeps the sub-second digits these two measure with.


def _zone_the_host_column(path, offset="+02:00"):
    """Append a zone to every `Phone timestamp` cell and change nothing else — same rows, same device
    column, same everything the readers measure. The only difference is the one under test."""
    lines = path.read_text().splitlines()
    out = [lines[0]]
    for ln in lines[1:]:
        cells = ln.split(";")
        if cells[0] and cells[0][0].isdigit():
            cells[0] = cells[0] + offset
        out.append(";".join(cells))
    path.write_text("\n".join(out) + "\n")


def test_a_zoned_host_stamp_gives_the_residual_scan_the_SAME_answer(tmp_path):
    """The plant: one fixture, read twice, differing only in the zone — and a REAL worn interval, without
    which the comparison that used to raise is never reached."""
    start, end = T0, T0 + dt.timedelta(seconds=300)
    _ecg(tmp_path)
    ecg = tmp_path / f"{BASE}_ECG.txt"
    unzoned = si.residual_scan(str(ecg), start, end)
    _zone_the_host_column(ecg)
    zoned = si.residual_scan(str(ecg), start, end)
    assert zoned == unzoned, (
        "a zoned `Phone timestamp` must reach the same floating time as its zoneless twin "
        f"(Clock Contract §2 rule 2)\n  unzoned={unzoned}\n  zoned  ={zoned}"
    )
    assert unzoned["reason"] is None, "and the fixture is one the scan can actually judge"


def test_a_zoned_seam_row_gives_recorded_seams_the_SAME_answer(tmp_path):
    """The same plant on the seam reader, whose host stamps are joined on and then published as
    `host_ms` — so a zone that survived parsing would move the seam by the offset, not merely raise."""
    start, end = T0, T0 + dt.timedelta(seconds=300)
    _ecg(tmp_path)
    _seam_rows(tmp_path, [(1000, 123.0), (2000, -45.0)])
    primary = str(tmp_path / f"{BASE}_ECG.txt")
    unzoned = si.recorded_seams(primary, start, end)
    assert unzoned, "the control: the unzoned rows are read at all, or the comparison proves nothing"
    _zone_the_host_column(tmp_path / f"{BASE}_ECGSEAMS.txt")
    zoned = si.recorded_seams(primary, start, end)
    assert zoned == unzoned, f"unzoned={unzoned}\nzoned  ={zoned}"
    # ...and the host stamps keep their MILLISECONDS, which is what stopped this being a swap to
    # `parse_stamp`: that truncates at the second, and `residual_scan` measures at 1 ms.
    assert unzoned[0]["host_ms"] % 1000 == (T0 + dt.timedelta(milliseconds=1000)).microsecond // 1000


# ── THE TWELVE SURVIVORS THE REFUSAL HAD MASKED (2026-09-27) ────────────────────────────────────────
# `mutate_diff` is diff-scoped BY LINE, so the two-line parser swap above put every mutant of
# `recorded_seams` and `residual_scan` in scope. The gate had been REFUSING (exit 2, two globs testing
# zero mutants) because a sibling test crashed the scratch, and the refusal masked the real result: with
# the crash fixed the gate reports 12 survivors. Eight are killed below; four carry equivalence entries
# with a probe. None is a regression from this branch — they are the functions' standing debt, and the
# PR that makes them visible is the PR that pays it.

_NS = "sensor timestamp [ns]"


def _resid(d, rows, header=None, name="Polar_H10_02849638_20260920230000_ECG.txt", raw=None):
    """A residual-scan input written EXACTLY as given — no helper normalising the bytes, because several
    of these mutants live in how the file is DECODED and a tidying fixture would hide them."""
    p = d / name
    if raw is not None:
        p.write_bytes(raw)
        return str(p)
    head = header if header is not None else f"Phone timestamp;{_NS};ecg [uV]\n"
    p.write_text(head + "".join(rows), encoding="utf-8")
    return str(p)


def test_an_unparseable_seam_row_does_not_END_the_seam_scan(tmp_path):
    """KILLS recorded_seams `continue` → `break`. A row this reader cannot place splits nothing — and it
    must not take the rows AFTER it down with it, which is precisely what `break` would do."""
    lines = [
        "phone_ts;idx;device_step_ms\n",
        "2026-09-20T23:05:00.000;1;not-a-number\n",  # unplaceable: skipped, never fatal
        "2026-09-20T23:06:00.000;2;123.000\n",
    ]  # and THIS one must still be read
    (tmp_path / f"{BASE}_ECGSEAMS.txt").write_text("".join(lines))
    got = si.recorded_seams(str(tmp_path / f"{BASE}_ECG.txt"), T0, T0 + dt.timedelta(hours=1))
    assert [r["step_ms"] for r in got] == [123.0], (
        "the bad row is skipped and the good row after it is still read; `break` would return nothing"
    )


def test_a_row_outside_the_worn_interval_does_not_END_the_residual_scan(tmp_path):
    """KILLS residual_scan's worn-interval `continue` → `break`. Rows outside the interval are not
    anchors, but the scan continues past them — a device that was worn LATER in the file still counts."""
    rows = [
        "2026-09-20T22:00:00.000;0;1\n",  # before the interval: not an anchor
        "2026-09-20T23:10:00.000;1000000;1\n",  # inside
        "2026-09-20T23:20:00.000;3000000;1\n",  # inside, a different delta
        "2026-09-20T23:30:00.000;6000000;1\n",
    ]
    p = _resid(tmp_path, rows)
    got = si.residual_scan(p, T0, T0 + dt.timedelta(hours=1))
    assert got["reason"] is None and got["anchors"], (
        "the rows inside the interval are still scanned after one outside it; `break` loses them"
    )


def test_an_invalid_BYTE_does_not_stop_the_residual_scan(tmp_path):
    """KILLS `errors="replace"` → `errors=None` and the argument dropped. Strict decoding RAISES on a
    malformed byte; this reader replaces it, because one bad byte in a 160 MB night must not cost the
    night its timebase verdict. The byte sits in a trailing column so nothing measured depends on it."""
    raw = (
        f"Phone timestamp;{_NS};note\n".encode()
        + b"2026-09-20T23:10:00.000;1000000;caf\xff\n"  # 0xff: not valid UTF-8 in any position
        + b"2026-09-20T23:20:00.000;3000000;ok\n"
    )
    p = _resid(tmp_path, None, raw=raw)
    got = si.residual_scan(p, None, None)  # must not raise UnicodeDecodeError
    assert got["reason"] is None, got


def test_the_residual_scan_decodes_as_UTF_8_whatever_the_BOXES_locale_is(tmp_path):
    """KILLS `encoding="utf-8"` → `encoding=None` and the argument dropped — the pair that is NOT
    killable in `mutation_diff.root_reads`, and is killable here, because the decoded text reaches
    `int()` and `int()` accepts Unicode digits where a census comparison against filesystem names does
    not. `٣٠٠٠٠٠٠` is ARABIC-INDIC 3000000: it parses under utf-8 and becomes replacement characters
    under the C locale's ASCII, where the row is dropped and the anchor count falls.

    Run in a subprocess under `LC_ALL=C PYTHONUTF8=0`, the same probe shape as
    `test_the_sidecar_reader_does_not_depend_on_the_BOXES_locale`, because in THIS process the platform
    default IS utf-8 and the mutant would be indistinguishable."""
    import os
    import subprocess
    import sys

    rows = [
        "2026-09-20T23:10:00.000;1000000;1\n",
        "2026-09-20T23:20:00.000;٣٠٠٠٠٠٠;1\n",  # ٣٠٠٠٠٠٠
        "2026-09-20T23:30:00.000;6000000;1\n",
    ]
    p = _resid(tmp_path, rows)
    here = si.residual_scan(p, None, None)
    assert len(here["anchors"]) == 3, (
        f"the Unicode-digit row must PARSE here, or the probe below compares two drops: {here}"
    )
    env = {**os.environ, "LC_ALL": "C", "LANG": "C", "PYTHONUTF8": "0", "PYTHONCOERCECLOCALE": "0"}
    script = (
        f"import json,sys; sys.path.insert(0,{os.path.dirname(os.path.abspath(si.__file__))!r});"
        f"import solid_night_inputs as s;"
        f"print(len(s.residual_scan({p!r}, None, None)['anchors']))"
    )
    r = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, env=env)
    assert r.returncode == 0, f"the probe itself failed, which says nothing about encoding:\n{r.stderr[-500:]}"
    assert r.stdout.strip() == "3", (
        "the scan must read utf-8 whatever the ambient encoding is:\n"
        f"  C locale : {r.stdout.strip()} anchor(s)\n  this proc: 3"
    )


def test_the_header_is_stripped_of_its_NEWLINE_and_nothing_else(tmp_path):
    """KILLS `rstrip("\\n")` → `rstrip(None)`. The column name is matched EXACTLY, so a header whose last
    field carries a trailing space does not carry that column — and saying so is the honest answer, where
    stripping all trailing whitespace would silently accept a header this reader cannot vouch for."""
    p = _resid(
        tmp_path, ["2026-09-20T23:10:00.000;1000000;1\n"], header=f"Phone timestamp;{_NS} \n"
    )  # note the trailing space
    got = si.residual_scan(p, None, None)
    assert got.get("reason") and _NS in got["reason"], (
        "a trailing space means the exact column is absent; rstrip(None) would hide that"
    )


def test_a_single_row_has_no_delta_and_therefore_no_drawn_share(tmp_path):
    """KILLS `(top / total) if total else None` → `... if (total) or True else None`, which divides by
    zero the moment a file carries fewer than two usable rows. §∅: one row measures no INTERVAL, so the
    share is null rather than a number — and certainly rather than a crash."""
    p = _resid(tmp_path, ["2026-09-20T23:10:00.000;1000000;1\n"])
    got = si.residual_scan(p, None, None)
    assert got["drawn_share"] is None and got["reason"] is None, got


def test_PLANT_a_sidecar_whose_rows_and_own_TOTALS_disagree_is_refused(tmp_path):
    """residue 2026-09-27-seam-sidecar-rows-and-finals-agree — the tripwire, not a measurement.

    One writer instance writes both a seam row and the final line that counts it, and since #3170 the
    count follows the row, so they cannot disagree. If a reader ever finds them disagreeing, one of the
    two is describing a file it did not write and NEITHER can be trusted to answer "was the clock
    compared on this night" — so it refuses by name rather than picking a side.

    Measured 2026-09-27 over 132 sidecars (66 on the rig, 66 on the box): none disagree. This fires on
    nothing today and exists to notice the day it does.
    """
    _seam_rows(tmp_path, [(1000, 90000.0)], examined=5)  # one row, final says seams=1
    assert si.clocks(str(tmp_path), "H10")["status"] == "PASS", "the agreeing case still passes"

    p = tmp_path / f"{BASE}_ECGSEAMS.txt"
    p.write_text(p.read_text().replace("seams=1 examined=5", "seams=0 examined=5"))
    got = si.clocks(str(tmp_path), "H10")
    assert got["status"] == "UNKNOWN", ("a sidecar contradicting itself is refused, not believed", got)
    assert "disagree" in got["reason"] and "ECGSEAMS" in got["reason"], got["reason"]


def test_a_sidecar_with_SEVERAL_sessions_sums_their_totals_rather_than_taking_one(tmp_path):
    """The real multi-session shape, and why the tripwire counts across the whole file. A resumed
    file-set writes one `# final` per writer instance — the 2026-09-24 H10 carries three, `seams=0`,
    `seams=1`, `seams=0`, for one row — so a reader comparing any single total against the file's rows
    would read a disagreement that is not there. Summing is what makes the check true of the file."""
    lines = [
        "# stream=ecg rule=clock-seam bound_ms=60000 unit=ms basis=device-minus-host",
        "phone_ts;idx;device_step_ms;phone_delta_ms;residual_ms;host_offset_ms;at_rel_ms",
        "# final stream=ecg seams=0 examined=74605",
        f"{T0.strftime('%Y-%m-%dT%H:%M:%S.')}000;1;90000.000;0.000;90000.000;0.000;0.000",
        "# final stream=ecg seams=1 examined=3577",
        "",  # a blank line: a torn flush, or a trailing newline
        "# final stream=ecg seams=0 examined=3727891",
    ]
    (tmp_path / f"{BASE}_ECGSEAMS.txt").write_text("\n".join(lines) + "\n")
    assert si.clocks(str(tmp_path), "H10")["status"] == "PASS", "three totals summing to one row agree"
    # the blank line above is not a row: counting it would make every file with a trailing newline
    # contradict its own totals, which would turn the tripwire into noise on its first night


# ── `clocks`, at the edges the diff-scoped gate found unobserved ────────────────────────────────────


def _seams_raw(d, lines, name=BASE, stream="ECG"):
    (d / f"{name}_{stream}SEAMS.txt").write_text("\n".join(lines) + "\n")


def test_examined_is_SUMMED_across_sessions_not_taken_from_the_last(tmp_path):
    """A resumed file-set writes one `# final` per writer instance, and the LAST one can legitimately
    read `examined=0` — an instance that opened, wrote its header and took no second sample. Reading only
    that one answers "the clock was never compared" for a night that compared it 74,605 times."""
    _seams_raw(
        tmp_path,
        [
            "# stream=ecg rule=clock-seam bound_ms=60000 unit=ms basis=device-minus-host",
            "phone_ts;idx;device_step_ms;phone_delta_ms;residual_ms;host_offset_ms;at_rel_ms",
            "# final stream=ecg seams=0 examined=74605",
            "# final stream=ecg seams=0 examined=0",
        ],
    )
    assert si.clocks(str(tmp_path), "H10")["status"] == "PASS", "74,605 comparisons happened"


def test_a_single_examined_sample_is_a_comparison(tmp_path):
    """`> 0`, not `> 1`. One examined interval IS a device-vs-host comparison — the question §3.4 asks is
    whether the clocks were compared at all, not whether they were compared often."""
    _seams_raw(
        tmp_path,
        [
            "# stream=ecg rule=clock-seam bound_ms=60000 unit=ms basis=device-minus-host",
            "phone_ts;idx",
            "# final stream=ecg seams=0 examined=1",
        ],
    )
    assert si.clocks(str(tmp_path), "H10")["status"] == "PASS"


def test_the_row_count_is_a_COUNT_so_two_rows_are_two(tmp_path):
    """`+= 1`, not `= 1`. The tripwire compares rows against the claimed total, so a row count that
    saturates at one makes a two-seam file look like it contradicts itself."""
    _seam_rows(tmp_path, [(1000, 90000.0), (2000, 95000.0)], examined=9)
    assert si.clocks(str(tmp_path), "H10")["status"] == "PASS", "two rows, a final saying two"


def test_a_night_with_no_clock_evidence_SAYS_WHY(tmp_path):
    """The reason is the output. A bare UNKNOWN tells a reader the night is unjudged without telling them
    whether the evidence was absent, unreadable, or contradictory — and those need different fixes."""
    got = si.clocks(str(tmp_path), "H10")
    assert got["status"] == "UNKNOWN"
    assert got["reason"] == "no device-vs-host clock comparison recorded this night", got


def test_an_rtc_READ_with_no_offset_does_not_stop_the_search(tmp_path):
    """`continue`, never `break`. The ring logs a `read` row before it has an offset to report; stopping
    there answers "no clock evidence" for a night whose very next row carries the measurement."""
    (tmp_path / "Wellue_O2Ring-S_S8AW2100_20260920230000_RTCLOG.csv").write_text(
        "Phone timestamp;event;rtc_offset_s\nt;read;\nt;read;-1.6\n"
    )
    assert si.clocks(str(tmp_path), "O2Ring-S")["status"] == "PASS"


def test_an_rtc_row_needs_BOTH_enough_columns_AND_the_read_event(tmp_path):
    """`and`, not `or`. With `or`, a short row passes the length test by failing it and a `push` row
    passes by being long enough — both then index a column that is not there or read an offset that
    belongs to another event."""
    (tmp_path / "Wellue_O2Ring-S_S8AW2100_20260920230000_RTCLOG.csv").write_text(
        "Phone timestamp;event;rtc_offset_s\nt;read\nt;push;-9.9\n"
    )
    got = si.clocks(str(tmp_path), "O2Ring-S")
    assert got["status"] == "UNKNOWN", (
        "a `read` with no offset column and a `push` with one are neither of them a recorded comparison",
        got,
    )


def test_an_rtc_offset_with_trailing_whitespace_is_still_read(tmp_path):
    """`rstrip("\\n")`, deliberately narrow: the value is parsed with `float`, which tolerates surrounding
    space, so stripping only the newline keeps the column's own content intact. Stripping ALL whitespace
    would also silently swallow a field that is nothing but spaces — an absent measurement — into the
    same shape as a present one."""
    (tmp_path / "Wellue_O2Ring-S_S8AW2100_20260920230000_RTCLOG.csv").write_text(
        "Phone timestamp;event;rtc_offset_s\nt;read; -1.6 \n"
    )
    assert si.clocks(str(tmp_path), "O2Ring-S")["status"] == "PASS"


def _in_c_locale(fn):
    """Run `fn` with LC_CTYPE=C, restored after. A default-encoding read then decodes as ASCII, which is
    what makes an omitted `encoding="utf-8"` observable — both files are read on a box whose unit may
    have been started in any locale."""
    import locale

    before = locale.setlocale(locale.LC_CTYPE)
    try:
        locale.setlocale(locale.LC_CTYPE, "C")
        return fn()
    finally:
        locale.setlocale(locale.LC_CTYPE, before)


def test_both_sidecars_are_read_as_UTF8_whatever_the_boxs_locale_is(tmp_path):
    """A stream name or an operator note can carry non-ASCII, and `errors="replace"` means a wrong codec
    does not raise — it substitutes U+FFFD and the line silently stops matching. Under `LC_CTYPE=C` a
    default-encoding read decodes as ASCII, so an omitted `encoding` turns a `# final` line into one the
    regex no longer matches and the night reads as having no clock evidence."""
    _seams_raw(
        tmp_path,
        [
            "# stream=ecg rule=clock-seam bound_ms=60000 unit=ms basis=device-minus-host réveil",
            "phone_ts;idx",
            "# final stream=ecg seams=0 examined=7",
        ],
    )
    assert _in_c_locale(lambda: si.clocks(str(tmp_path), "H10"))["status"] == "PASS", "seams sidecar"

    (tmp_path / f"{BASE}_ECGSEAMS.txt").unlink()
    (tmp_path / "Wellue_O2Ring-S_S8AW2100_20260920230000_RTCLOG.csv").write_text(
        "Phone timestamp;event;rtc_offset_s\nt;note;réveil du capteur\nt;read;-1.6\n", encoding="utf-8"
    )
    assert _in_c_locale(lambda: si.clocks(str(tmp_path), "O2Ring-S"))["status"] == "PASS", "rtc log"


def test_both_sidecars_REPLACE_an_undecodable_byte_rather_than_dying_on_it(tmp_path):
    """`errors="replace"`, kept. A torn byte is a live-journal shape; a strict decode raises inside the
    audit and takes the whole night's clock evidence with it, where the rows either side still answer."""
    p = tmp_path / f"{BASE}_ECGSEAMS.txt"
    with open(p, "wb") as fh:
        fh.write(b"# stream=ecg rule=clock-seam \xff\xfe torn\n")
        fh.write(b"phone_ts;idx\n# final stream=ecg seams=0 examined=7\n")
    assert si.clocks(str(tmp_path), "H10")["status"] == "PASS", "seams sidecar"

    p.unlink()
    r = tmp_path / "Wellue_O2Ring-S_S8AW2100_20260920230000_RTCLOG.csv"
    with open(r, "wb") as fh:
        fh.write(b"Phone timestamp;event;rtc_offset_s\nt;note;\xff\xfe\nt;read;-1.6\n")
    assert si.clocks(str(tmp_path), "O2Ring-S")["status"] == "PASS", "rtc log"


# ── completeness on a POLLED stream: the denominator must be stated, not manufactured ───────────────

RING = {"name": "Wellue O2Ring-S", "model": "O2Ring-S"}
RING_BASE = "Wellue_O2Ring-S_S8AW2100_20260920230000"


def _spo2(d, rows, period_s=1.0, expected=None, signal="spo2_hr_motion@1Hz"):
    """A ring `_SPO2.csv` plus the acquisition evidence its writer lays beside it. `period_s` is the POLL
    period: the box sleeps a fixed interval and then does the work, so the real cadence is 1 s + work."""
    p = d / f"{RING_BASE}_SPO2.csv"
    out = []
    for i in range(rows):
        t = T0 + dt.timedelta(seconds=i * period_s)
        out.append(f"{t:%H:%M:%S %d/%m/%Y},97")
    p.write_text("Time,Oxygen Level\n" + "\n".join(out) + "\n")
    ev = {"signal": signal, "source": "live", "expected_sample_count": "UNKNOWN" if expected is None else expected}
    (d / (p.name + ".meta.json")).write_text(json.dumps({"acquisition_evidence": ev}))
    return p


def test_a_polled_stream_does_not_bind_the_completeness_band(tmp_path):
    """The 2026-09-28 ring night in miniature: the poll period is the sleep PLUS the work, so the count
    drifts below the nominal on a night when nothing was lost. Dividing by the `@1Hz` in the signal NAME
    produced a FAIL about drift."""
    _spo2(tmp_path, 197, period_s=1.0149)
    out = si.completeness(
        str(tmp_path),
        RING["name"],
        "O2Ring-S",
        [str(tmp_path / f"{RING_BASE}_SPO2.csv")],
        T0,
        T0 + dt.timedelta(seconds=200),
    )
    assert out["status"] == "NOT_APPLICABLE"
    assert "polled stream, rate declared not negotiated" in out["reason"]
    assert "1 Hz is the nominal in the signal name" in out["reason"]
    assert "continuity band" in out["reason"], "the coverage question is named, not dropped"


def _charger_set(d, rows=0, stamp="20260921053645"):
    """The file set the box opens when the ring reconnects on its charger: a `_SPO2.csv` with no sidecar,
    because the writer lays the acquisition evidence down only when the set closes."""
    p = d / f"Wellue_O2Ring-S_S8AW2100_{stamp}_SPO2.csv"
    t = [f"{T0 + dt.timedelta(seconds=i):%H:%M:%S %d/%m/%Y},97" for i in range(rows)]
    p.write_text("Time,Oxygen Level\n" + "".join(x + "\n" for x in t))
    return str(p)


def test_a_file_with_NO_ROW_in_the_interval_gets_no_vote_on_the_denominator(tmp_path):
    """🔴 THE 2026-10-21 RING NIGHT. The recording declared `@1Hz`; a set opened on the charger two
    minutes before the judge ran held no row and no sidecar, and its missing rate made the band UNKNOWN."""
    night = [str(_spo2(tmp_path, 197, period_s=1.0149)), _charger_set(tmp_path)]
    end = T0 + dt.timedelta(seconds=200)
    out = si.completeness(str(tmp_path), RING["name"], "O2Ring-S", night, T0, end)
    assert out["status"] == "NOT_APPLICABLE", out
    assert "polled stream, rate declared not negotiated" in out["reason"]
    _spo2(tmp_path, 200, expected=200)
    out = si.completeness(str(tmp_path), RING["name"], "O2Ring-S", night, T0, end)
    assert out == {"status": "PASS", "reason": None}, "an empty set does not block a STATED count either"


def test_a_file_with_ONE_row_in_the_interval_still_votes(tmp_path):
    """The line is zero rows, not few: one row inside the interval is a stream that ran, and its missing
    rate stays the band's answer (§∅ — the judge never fills a rate in for it)."""
    night = [str(_spo2(tmp_path, 197)), _charger_set(tmp_path, rows=1)]
    out = si.completeness(str(tmp_path), RING["name"], "O2Ring-S", night, T0, T0 + dt.timedelta(seconds=200))
    assert out == {"status": "UNKNOWN", "reason": "no rate declared in the stream's acquisition evidence"}


def test_when_NO_file_has_a_row_every_file_votes_as_before(tmp_path):
    """No row anywhere leaves nothing to prefer, so the filter steps aside and the sidecar-less file's
    missing rate is still the reason — never a rate borrowed from a file that measured nothing either."""
    night = [_charger_set(tmp_path), str(_spo2(tmp_path, 0))]
    out = si.completeness(str(tmp_path), RING["name"], "O2Ring-S", night, T0, T0 + dt.timedelta(seconds=200))
    assert out == {"status": "UNKNOWN", "reason": "no rate declared in the stream's acquisition evidence"}


def test_a_writer_that_STATES_its_expected_count_is_judged_against_that_number(tmp_path):
    """The rule self-heals: the box already writes a real `expected_sample_count` for downloaded
    `STORED.dat` sessions, so the day the live writer can state one, completeness binds again — against
    the number the writer stated, never against a nominal."""
    _spo2(tmp_path, 200, expected=200)
    p = [str(tmp_path / f"{RING_BASE}_SPO2.csv")]
    assert si.completeness(str(tmp_path), RING["name"], "O2Ring-S", p, T0, T0 + dt.timedelta(seconds=200)) == {
        "status": "PASS",
        "reason": None,
    }
    _spo2(tmp_path, 150, expected=200)
    out = si.completeness(str(tmp_path), RING["name"], "O2Ring-S", p, T0, T0 + dt.timedelta(seconds=200))
    assert out["status"] == "FAIL"
    assert "expected_sample_count stated beside the stream" in out["reason"], "the FAIL names its basis"
    assert "200 expected" in out["reason"]


def test_a_stated_count_that_is_not_a_positive_integer_is_no_count_at_all(tmp_path):
    """§∅: `"UNKNOWN"`, a zero, a float and a bool are each an absence of a count, not a count. `True` is
    an `int` in Python and would otherwise read as an expectation of one sample."""
    p = [str(tmp_path / f"{RING_BASE}_SPO2.csv")]
    for bad in (None, 0, -5, 1.5, True, "200"):
        _spo2(tmp_path, 197, period_s=1.0149, expected=bad)
        assert si.stated_expected_count(p[0]) is None, bad
        assert (
            si.completeness(str(tmp_path), RING["name"], "O2Ring-S", p, T0, T0 + dt.timedelta(seconds=200))["status"]
            == "NOT_APPLICABLE"
        ), bad


def test_a_stream_with_no_meta_at_all_is_still_UNKNOWN_not_inapplicable(tmp_path):
    """No evidence beside the stream is a different answer from evidence that says the rule does not
    bind: without it there is no rate either, and an undecided band must not read as an excused one."""
    (tmp_path / f"{RING_BASE}_SPO2.csv").write_text("Time,Oxygen Level\n23:00:00 20/09/2026,97\n")
    out = si.completeness(
        str(tmp_path),
        RING["name"],
        "O2Ring-S",
        [str(tmp_path / f"{RING_BASE}_SPO2.csv")],
        T0,
        T0 + dt.timedelta(seconds=200),
    )
    assert out == {"status": "UNKNOWN", "reason": "no rate declared in the stream's acquisition evidence"}


def test_a_NEGOTIATED_rate_still_binds_the_band_exactly_as_before(tmp_path):
    """The change must not reach the PMD streams, which is where this band has always done its work: the
    H10's rate comes from a record of what the device and host AGREED, and `rate x span` is a completeness
    measure for a clocked stream."""
    _ecg(tmp_path)
    _seams(tmp_path)
    _audit(tmp_path)
    b = _bands(tmp_path)[H10["name"]]["bands"]["completeness"]
    assert b["status"] == "PASS"
    _ecg(tmp_path, seconds=100)
    out = _bands(tmp_path)[H10["name"]]["bands"]["completeness"]
    assert out["status"] == "FAIL" and "at 2 Hz" in out["reason"]


# ── the drain: what the band's EDGES and its message actually say (#3243's 18 survivors) ─────────────


def test_the_completeness_band_is_INCLUSIVE_at_both_edges(tmp_path):
    """0.99 and 1.01 are the band, not the first values outside it. A night at exactly 99 % PASSES — an
    exclusive edge would fail the one measurement the bar was chosen to admit, and the bar was set at ten
    times a healthy H10 night's shortfall precisely so the edge is reachable."""
    assert si._complete_ratio(99, 100.0, "basis") == {"status": "PASS", "reason": None}
    assert si._complete_ratio(101, 100.0, "basis") == {"status": "PASS", "reason": None}
    assert si._complete_ratio(9899, 10000.0, "basis")["status"] == "FAIL", "just under 0.99 is out"
    assert si._complete_ratio(10101, 10000.0, "basis")["status"] == "FAIL", "just over 1.01 is out"


def test_a_completeness_FAIL_states_the_rows_the_denominator_and_the_percentage(tmp_path):
    """A percentage with no denominator behind it cannot be argued with, and the numbers are the whole
    reason the band's reason exists — an operator reads them to tell a short night from a wrong rate."""
    out = si._complete_ratio(23826, 24179.0, "at 1 Hz")
    assert out["status"] == "FAIL"
    assert out["reason"] == "23826 rows against 24179 expected at 1 Hz = 98.54 %", out["reason"]


def test_a_stated_count_of_ONE_is_a_count(tmp_path):
    """`n > 0`, not `n > 1`. A one-sample stream is a real stream, and treating its stated count as absent
    would send it to the no-denominator path with a count sitting right there in its evidence."""
    p = tmp_path / f"{RING_BASE}_SPO2.csv"
    p.write_text("Time,Oxygen Level\n23:00:00 20/09/2026,97\n")
    (tmp_path / (p.name + ".meta.json")).write_text(json.dumps({"acquisition_evidence": {"expected_sample_count": 1}}))
    assert si.stated_expected_count(str(p)) == 1


def test_a_worn_interval_of_exactly_ONE_expected_sample_is_still_a_length(tmp_path):
    """`expected <= 0` is the refusal, not `expected <= 1`: a one-sample expectation is small, not absent,
    and refusing it would read as "the worn interval has no length" about an interval that has one.

    Driven through `completeness` itself, at the one denominator that separates the two cuts: 2 Hz over
    half a second is expected == 1.0 exactly. Asserting `_complete_ratio` instead would never reach the
    guard — it lives one call up."""
    _ecg(tmp_path)
    _seams(tmp_path)  # 2 Hz
    p = [str(tmp_path / f"{BASE}_ECG.txt")]
    out = si.completeness(str(tmp_path), H10["name"], "H10", p, T0, T0 + dt.timedelta(seconds=0.5))
    assert out["reason"] != "the worn interval has no length", "one expected sample is a length"
    assert out["status"] in ("PASS", "FAIL"), out


def test_the_no_length_refusal_carries_the_STATUS_WORD_and_not_a_null(tmp_path):
    """§∅ and §🧾 together: a decision whose status is None is not a decision, and `device_outcome` would
    refuse it — but only if some test ever drives this arm."""
    _ecg(tmp_path)
    _seams(tmp_path)
    p = [str(tmp_path / f"{BASE}_ECG.txt")]
    out = si.completeness(str(tmp_path), H10["name"], "H10", p, T0, T0)  # zero-length interval
    assert out == {"status": "UNKNOWN", "reason": "the worn interval has no length"}


def test_COMPLETENESS_looks_the_rate_up_for_THIS_DEVICE(tmp_path):
    """`PMDNEG.csv` is per device, so dropping the device from `completeness`'s lookup judges the night
    against a denominator belonging to a different sensor — or against none at all, which reads as
    "negotiated rate not written beside the stream" about a stream whose rate IS written.

    There is no seam sidecar here on purpose: with one, the rate comes from the file and the device is
    never consulted, so the mutant would survive a test that looks right."""
    _ecg(tmp_path)
    p = [str(tmp_path / f"{BASE}_ECG.txt")]
    (tmp_path / "PMDNEG.csv").write_text(
        "Phone timestamp;device;address;stream;requested_hz;offered_hz;chosen_hz;ack;how\n"
        "t;Polar H10 02849638;a;ecg;;;2;ok;negotiated\n"
    )
    out = si.completeness(str(tmp_path), H10["name"], "H10", p, T0, T0 + dt.timedelta(seconds=200))
    assert out == {"status": "PASS", "reason": None}, out
    # the same call for a device with no row of its own cannot borrow the H10's rate
    out = si.completeness(str(tmp_path), "SOMEBODY ELSE", "H10", p, T0, T0 + dt.timedelta(seconds=200))
    assert out["reason"] == "negotiated rate not written beside the stream (#2912)"


def test_a_rate_of_exactly_ONE_HERTZ_is_a_rate(tmp_path):
    """`> 0`, not `> 1` — and this is not academic: 1 Hz is the O2Ring's own declared rate, the stream this
    whole unit is about. Rejecting it would send every ring night down the no-rate path."""
    _ecg(tmp_path)
    _seams(tmp_path, rate="1")
    p = str(tmp_path / f"{BASE}_ECG.txt")
    assert si.negotiated_rate(str(tmp_path), H10["name"], "H10", p) == (1.0, "the stream's own # pmd line")
    (tmp_path / f"{BASE}_ECGSEAMS.txt").unlink()
    (tmp_path / "PMDNEG.csv").write_text(
        "Phone timestamp;device;address;stream;requested_hz;offered_hz;chosen_hz;ack;how\n"
        "t;Polar H10 02849638;a;ecg;;;1;ok;negotiated\n"
    )
    assert si.negotiated_rate(str(tmp_path), H10["name"], "H10", p) == (1.0, "PMDNEG.csv")


def test_a_PMDNEG_row_of_EXACTLY_eight_cells_is_read(tmp_path):
    """`len(p) >= 8`, and the boundary is the row the box actually writes when `how` is empty — a `> 8` or
    `>= 9` cut drops it and the rate silently becomes unavailable."""
    _ecg(tmp_path)
    p = str(tmp_path / f"{BASE}_ECG.txt")
    (tmp_path / "PMDNEG.csv").write_text(
        "Phone timestamp;device;address;stream;requested_hz;offered_hz;chosen_hz;ack\n"
        "t;Polar H10 02849638;a;ecg;;;130;ok\n"
    )
    assert si.negotiated_rate(str(tmp_path), H10["name"], "H10", p) == (130.0, "PMDNEG.csv")


def test_the_PMDNEG_reader_declares_its_encoding_AND_degrades_on_a_bad_byte(tmp_path):
    """The same two claims as the sidecar readers above, for the one reader E17's diff pulled into scope.

    `errors="replace"` is testable in process: a PMDNEG row carrying a byte that is not valid UTF-8 must
    still yield the stream's rate, because a `UnicodeDecodeError` here would take the whole night's
    verdict down over one mangled device name. `encoding="utf-8"` is not — it is a claim about the BOX,
    and on a UTF-8 machine `encoding=None` behaves identically — so it is asserted on the CALL with
    `-X warn_default_encoding`, exactly as the seam readers are. The in-process call first is NOT
    redundant: mutmut picks a mutant's tests from COVERAGE, and a subprocess is invisible to the tracer.
    """
    import subprocess
    import sys

    _ecg(tmp_path)
    p = str(tmp_path / f"{BASE}_ECG.txt")
    (tmp_path / "PMDNEG.csv").write_bytes(
        b"Phone timestamp;device;address;stream;requested_hz;offered_hz;chosen_hz;ack;how\n"
        b"t;Polar \xff\xfe H10;a;ecg;;;99;ok;negotiated\n"
        b"t;Polar H10 02849638;a;ecg;;;130;ok;negotiated\n"
    )
    assert si.negotiated_rate(str(tmp_path), H10["name"], "H10", p) == (130.0, "PMDNEG.csv")
    src = (
        "import solid_night_inputs as si\n"
        f"r = si.negotiated_rate({str(tmp_path)!r}, {H10['name']!r}, 'H10', {p!r})\n"
        "assert r == (130.0, 'PMDNEG.csv'), r\n"
    )
    r = subprocess.run(
        [sys.executable, "-X", "warn_default_encoding", "-W", "error::EncodingWarning", "-c", src],
        capture_output=True,
        text=True,
        cwd=str(si.__file__).rsplit("/", 1)[0],
    )
    assert r.returncode == 0, r.stderr


# ── SOLID-NIGHT §A5 — the unrecorded-shift tripwire ─────────────────────────────────────────────────


def _axis(
    minutes=10,
    rate=2.0,
    step_ms=0.0,
    at_min=5.0,
    rows_hz=None,
    cut_at_min=None,
    latency_from_min=None,
    gap_min=None,
    gap_s=30.0,
):
    """A two-clock stream with a plantable device-clock STEP and a plantable delivery collapse.

    `step_ms` shifts the DEVICE column from `at_min` onward — host arrival is untouched, so the residual
    (host − device) moves by exactly that much and STAYS there, which is what a clock step looks like and
    what a latency transient does not. `latency_from_min` thins the rows instead, leaving the residual
    alone: that is the 09-19 shape Guard 1 exists to refuse."""
    rows = []
    t0 = T0
    n = int(minutes * 60 * (rows_hz or rate))
    for i in range(n):
        sec = i / (rows_hz or rate)
        host = t0 + dt.timedelta(seconds=sec)
        if cut_at_min is not None and sec >= cut_at_min * 60:
            break
        if latency_from_min is not None and sec >= latency_from_min * 60 and i % 4:
            continue  # the link delivers a quarter of the rows: a backlog, not a step
        if gap_min is not None and gap_min * 60 <= sec < gap_min * 60 + gap_s:
            continue  # nothing arrives at all for `gap_s`: the after-window is not flowing normally
        # DEVICE JITTER IS NOT DECORATION. A perfectly regular device column is a DRAWN axis by the band's
        # own test (99.9 % modal delta), and the night is refused before the tripwire is ever consulted.
        jit = (i * 37) % 101 - 50  # 101 distinct offsets, so no delta value can dominate
        dev_ns = int(sec * 1e9) + jit * 1_000_000 - (int(step_ms * 1e6) if sec >= at_min * 60 else 0)
        rows.append(f"{host:%Y-%m-%dT%H:%M:%S}.{host.microsecond // 1000:03d};{dev_ns};1")
    return "Phone timestamp;sensor timestamp [ns];ecg\n" + "\n".join(rows) + "\n"


def test_the_DEVICE_COLUMN_may_be_the_LAST_one_in_the_header(tmp_path):
    """The header is resolved by NAME, so the device column's POSITION is not part of the contract — and
    when it is last, the header line's own newline is still attached to it. The box itself wrote a
    different column order until 2026-08-05 (`5e5ac71a`, see `loss_audit.py`), a Polar Sensor Logger
    export is a first-class input (CLAUDE.md §🎙️) and `test_loss_audit.py`'s `_polar(dev_last=True)`
    already exercises exactly this shape. `rstrip` is what makes the name match: `lstrip` leaves
    `"sensor timestamp [ns]\n"`, the membership test misses, and a two-clock stream reports NO DEVICE
    CLOCK — the axis is not measured and §A5 never runs over it."""
    cols = _axis().splitlines()
    hdr = cols[0].split(";")
    assert hdr[1] == si._SENSOR_NS_COL, "the helper writes the device column second; this test moves it last"
    reordered = [";".join([hdr[0], hdr[2], hdr[1]])]
    for line in cols[1:]:
        c = line.split(";")
        reordered.append(";".join([c[0], c[2], c[1]]))
    p = tmp_path / f"{BASE}_ECG.txt"
    p.write_text("\n".join(reordered) + "\n")
    scan = si.residual_scan(str(p), None, None)
    assert scan["reason"] is None, scan["reason"]
    assert len(scan["anchors"]) > 2, "the device column was found and the axis was measured"


def _a5(d, *, records=(), nominal=2.0, **kw):
    p = d / f"{BASE}_ECG.txt"
    p.write_text(_axis(**kw))
    scan = si.residual_scan(str(p), None, None)
    return si.unrecorded_shift(scan, [r.timestamp() * 1000.0 for r in records], nominal)


def test_CONTROL_a_stepless_night_trips_nothing(tmp_path):
    """The control the owner asked for: no step planted, no candidate found, so the band may PASS."""
    assert _a5(tmp_path) is None


def test_a_planted_unrecorded_step_fires_the_tripwire_as_UNKNOWN_never_FAIL(tmp_path):
    """The fire is UNKNOWN `unrecorded-shift-candidate`. It is NOT a FAIL, and that is the whole shape of
    A5: over n = 36 clean nights the corpus holds zero true unrecorded steps, so the detector has never
    been validated against the thing it would convict."""
    out = _a5(tmp_path, step_ms=4000.0)
    assert out["status"] == "UNKNOWN"
    assert "unrecorded-shift-candidate" in out["reason"]
    assert "+4 s persistent shift" in out["reason"]
    assert "no record in any of the three sources" in out["reason"]
    # ONE VANTAGE PER 10 s BIN, and the count is derived rather than magic: the 600 s segment is eligible
    # from +90 s (the before-window's width) to −120 s (the after-window's), so 390 s / `A5_BIN_S` = 39.
    # This is the ONLY thing the one-per-bin dedup changes — with `_win_median` bisected, defeating it
    # evaluates every anchor, finishes just as fast and returns the same verdict. Without this assertion
    # that mutant is an honest survivor; with it, it dies on the number.
    assert out["vantages"] == 39
    assert out["vantages"] == int((10 * 60 - 90 - 120) / si.A5_BIN_S) + 0


def test_a_step_the_box_RECORDED_is_not_a_finding(tmp_path):
    """The 2026-08-18 mistake, planted: the same step with a clock event logged 68 s later — the real lag
    in that night's journal — must not be convicted."""
    rec = T0 + dt.timedelta(minutes=5, seconds=68)
    assert _a5(tmp_path, step_ms=4000.0, records=(rec,)) is None


def test_a_record_just_OUTSIDE_the_match_window_does_not_excuse_the_step(tmp_path):
    """The window is pre-stated at 300 s and is not a licence to absorb any nearby event."""
    rec = T0 + dt.timedelta(minutes=5, seconds=si.A5_RECORD_NEAR_S + 30)
    out = _a5(tmp_path, step_ms=4000.0, records=(rec,))
    assert out is not None and "unrecorded-shift-candidate" in out["reason"]


def test_clock_sets_too_dense_to_attribute_are_named_not_convicted(tmp_path):
    """The 08-28 → 09-12 resync storm: one set every ~5.5 min, where flips minutes apart cannot be
    assigned to one another. The records sit inside the persistence span but outside the match window."""
    recs = [T0 + dt.timedelta(minutes=5, seconds=s) for s in (-85, 115)]
    out = _a5(tmp_path, step_ms=4000.0, records=recs)
    assert out["status"] == "UNKNOWN" and "too dense to attribute" in out["reason"]


def test_GUARD_1_a_delivery_collapse_is_a_latency_regime_not_a_step(tmp_path):
    """09-19, the night that shaped both guards: the residual ramps while the ROW RATE collapses to
    25–90 % of nominal. A clock step holds delivery at the nominal rate while the level moves."""
    out = _a5(tmp_path, step_ms=4000.0, latency_from_min=5.0)
    assert out["status"] == "UNKNOWN" and "latency regime" in out["reason"]
    assert "rows/s against a nominal" in out["reason"]


def test_GUARD_2_a_step_at_the_end_of_the_stream_cannot_establish_persistence(tmp_path):
    """The level "after" must be measured on data that exists: 09-19's after-window sat inside the
    backlog, just before the link was cut."""
    # The gap sits just AFTER the after-window (which runs to +120 s) and inside `A5_GAP_NEAR_S` of its
    # end, so delivery inside the window is nominal and Guard 1 has nothing to say: this isolates Guard 2.
    out = _a5(tmp_path, step_ms=4000.0, at_min=5.0, gap_min=425.0 / 60.0, gap_s=3.0)
    assert out["status"] == "UNKNOWN" and "persistence across a gap" in out["reason"]


def test_a_guard_that_CANNOT_BE_APPLIED_stops_the_fire_rather_than_skipping(tmp_path):
    """Both guards must PASS before the tripwire may fire, so a nominal rate that is not recorded beside
    the stream stops it — the only positive the first cut of this detector produced was one Guard 1 would
    have refused."""
    out = _a5(tmp_path, step_ms=4000.0, nominal=None)
    assert out["status"] == "UNKNOWN" and "Guard 1 (delivery rate) could not be applied" in out["reason"]


def test_a_shift_UNDER_the_pre_stated_bound_is_not_a_candidate(tmp_path):
    """The bound is 1 s against a quiet windowed-shift p99.9 of 81 ms over n = 36 clean nights, pre-stated
    in the brief and never derived from a night being judged."""
    assert _a5(tmp_path, step_ms=si.A5_STEP_MS - 200.0) is None
    assert _a5(tmp_path, step_ms=si.A5_STEP_MS + 200.0) is not None


def test_a_TRANSIENT_that_returns_is_not_a_step(tmp_path):
    """Persistence, never the windowed peak: 1 237 of 1 756 corpus events above 1 s were delivery-latency
    transients that RETURN. A peak detector convicts every one of them."""
    p = tmp_path / f"{BASE}_ECG.txt"
    rows, t0 = [], T0
    for i in range(10 * 60 * 2):
        sec = i / 2.0
        host = t0 + dt.timedelta(seconds=sec)
        bump = int(4000 * 1e6) if 300.0 <= sec < 320.0 else 0  # a 20 s excursion that comes back
        rows.append(f"{host:%Y-%m-%dT%H:%M:%S}.{host.microsecond // 1000:03d};{int(sec * 1e9) - bump};1")
    p.write_text("Phone timestamp;sensor timestamp [ns];ecg\n" + "\n".join(rows) + "\n")
    assert si.unrecorded_shift(si.residual_scan(str(p), None, None), [], 2.0) is None


def _clocksync(d, rows, name="2026-09-20"):
    p = d / name
    p.mkdir(exist_ok=True)
    (p / "CLOCKSYNC.csv").write_text("Phone timestamp;device;address;event;skew_sec;detail\n" + "\n".join(rows) + "\n")


def test_the_record_set_reads_CLOCKSYNC_from_the_NEXT_date_too(tmp_path):
    """`writers.clocksync_row` keys a row by the EVENT's wall date, so a cross-midnight session leaves its
    late rows in the NEXT date's folder. A night that ends at 04:00 would otherwise have every
    post-midnight sync invisible — and missing the record is the one failure mode this must not have."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    (night / "LOSS-AUDIT.json").write_text(json.dumps({"clock_events": []}))
    _clocksync(tmp_path, ["2026-09-21T00:30:00;Polar H10 02849638;a;resynced;1.0;watchdog"], name="2026-09-21")
    recs, how = si.clock_records(
        str(night), H10["name"], str(night / f"{BASE}_ECG.txt"), T0, T0 + dt.timedelta(hours=8)
    )
    assert len(recs) == 1 and "CLOCKSYNC.csv" in how


# ── the MAGNITUDE each record names, which is what joins two records into one event ──────────────────


def _skews(night, rows=(), seams=(), records=None):
    """The two of the three record sources that carry a magnitude, written into one night.

    `records` is the record set the map is keyed by — `clock_records`'s own output in production. It
    defaults to every instant the fixture plants, which is what the night's own record set holds when
    every row sits inside the worn interval; a test that means to leave one out passes the set it means.
    """
    if seams:
        _seam_rows(night, list(seams))
    if rows:
        _clocksync(night.parent, list(rows), name=night.name)
    if records is None:
        records = [(T0 + dt.timedelta(milliseconds=ms)).timestamp() * 1000.0 for ms, _step in seams]
        records += [dt.datetime.fromisoformat(r.split(";")[0]).timestamp() * 1000.0 for r in rows]
    return si.clock_record_skews(str(night), H10["name"], str(night / f"{BASE}_ECG.txt"), records)


def test_a_RECORD_NAMES_A_MAGNITUDE_ONLY_WHEN_ITS_CELL_HOLDS_ONE(tmp_path):
    """`writers.append_clock_sync_event` leaves the skew cell BLANK when the event measured none, so
    every unusable cell here is absence and names no magnitude (§∅). `float()` accepts "nan" and "inf",
    which is why the finite guard is separate from the parse, and a row can stop before the cell
    entirely — `deferred-absent` rows do.

    A row with no magnitude is NOT dropped from the record set: it still records a clock event, and
    `_clock_event_clusters` clusters it on time alone. Only the magnitude goes absent.

    THE CELL COUNT IS A LOWER BOUND, NOT A WIDTH. A row that stops AT the skew cell carries it, and the
    last row below is that row — six cells is the writer's full shape, five is this one, and the mutation
    gate found the difference by widening the bound to six (`x__clocksync_records__mutmut_69`)."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    out = _skews(
        night,
        rows=[
            f"2026-09-20T23:10:00;{H10['name']};a;resynced;1.5;watchdog",
            f"2026-09-20T23:11:00;{H10['name']};a;resynced;;watchdog",
            f"2026-09-20T23:12:00;{H10['name']};a;resynced;abc;watchdog",
            f"2026-09-20T23:13:00;{H10['name']};a;resynced;nan;watchdog",
            f"2026-09-20T23:14:00;{H10['name']};a;resynced;inf;watchdog",
            f"2026-09-20T23:15:00;{H10['name']};a;resynced",
            f"2026-09-20T23:16:00;{H10['name']};a;resynced;2.5",
        ],
    )
    assert out == {
        dt.datetime(2026, 9, 20, 23, 10, 0).timestamp() * 1000.0: 1.5,
        dt.datetime(2026, 9, 20, 23, 16, 0).timestamp() * 1000.0: 2.5,
    }, out


def test_NOTHING_NAMING_A_MAGNITUDE_is_the_EMPTY_MAP_and_not_a_refusal(tmp_path):
    """A missing key IS the absence the clustering reads, so this reports `{}` rather than `None`: the
    record set's own readability is answered by `clock_records`, and a second refusal channel here would
    be a second chance to disagree with it."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    assert _skews(night) == {}


def test_a_SEAM_STEP_NAMES_A_MAGNITUDE_and_the_CSV_WINS_THE_SAME_INSTANT(tmp_path):
    """The seam sidecar's `step_ms` is the other source. Where the two land on one host ms they describe
    ONE event, and the row written by the sync is the one that measured the skew — so it wins. A seam
    whose step did not parse finite carries `None`, and a magnitude nobody measured is not a number."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    at_ms = 600_000.0
    key = (T0 + dt.timedelta(milliseconds=at_ms)).timestamp() * 1000.0
    assert _skews(night, seams=[(at_ms, 4000.0)]) == {key: 4.0}, "ms in the sidecar, seconds in the map"
    stamp = (T0 + dt.timedelta(milliseconds=at_ms)).strftime("%Y-%m-%dT%H:%M:%S")
    both = _skews(night, rows=[f"{stamp};{H10['name']};a;resynced;-3.5;watchdog"], seams=[(at_ms, 4000.0)])
    assert both == {key: -3.5}, both


def test_a_SEAM_whose_STEP_IS_NOT_FINITE_names_NO_MAGNITUDE(tmp_path):
    """`float()` accepts "nan", so `recorded_seams` keeps the seam and nulls its step beside a named
    reason. The seam still splits the axis — it carries a host ms that parsed — and here it simply
    names no magnitude, which the clustering reads as absence rather than as a step of zero (§∅).

    Its own night: a CSV row left over from another call would win the instant and hide this."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    assert _skews(night, seams=[(600_000.0, float("nan"))]) == {}


def test_a_MAGNITUDE_THE_RECORD_SET_DOES_NOT_ADMIT_IS_NOT_IN_THE_MAP(tmp_path):
    """The records ARE the window here, and that is the whole of it: `clock_records` has already applied
    the worn interval to these same two files, so a second copy of the bound inside this function would
    be one more place for the two to disagree — and the mutation gate showed it was worse than that,
    because a mutant that dropped half of the second copy widened the map where nothing could see it.

    A seam and a CSV row the record set left out name nothing here, whatever their own cells say."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    at_ms = 600_000.0
    kept = (T0 + dt.timedelta(milliseconds=at_ms)).timestamp() * 1000.0
    out = _skews(
        night,
        rows=[f"2026-09-20T23:20:00;{H10['name']};a;resynced;7.5;watchdog"],
        seams=[(at_ms, 4000.0), (at_ms + 60_000.0, 9000.0)],
        records=[kept],
    )
    assert out == {kept: 4.0}, out


def test_an_UNREADABLE_CLOCKSYNC_does_not_ERASE_the_SEAM_s_MAGNITUDE(tmp_path):
    """The CSV reader refuses with `None` for a directory it cannot open, and that refusal must not take
    the seam's magnitude with it: the two sources are independent, and the seam was recorded."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    (night / "CLOCKSYNC.csv").mkdir()  # a directory at that name: open() raises OSError, not ValueError
    at_ms = 600_000.0
    assert _skews(night, seams=[(at_ms, 4000.0)]) == {(T0 + dt.timedelta(milliseconds=at_ms)).timestamp() * 1000.0: 4.0}


def test_EVERY_non_record_event_word_is_dropped_and_the_SET_is_pre_stated(tmp_path):
    """One case per member of `_A5_NON_RECORD_EVENTS`, and a case for the set itself.

    TUPLE MEMBERSHIP IS NOT A BRANCH, so the 100 % branch floor never asked which words the list holds.
    Until 2026-10-25 only `deferred-absent` was named here, and `deferred-after-pause` — 968 of the
    corpus's 19,455 CLOCKSYNC rows, the third most common word — sat outside the list AND outside
    `writers.append_clock_sync_event`'s own vocabulary docstring. A word the daemon emits and no list
    knows is read as a record of a clock write, which is how a non-write came to excuse a step.

    The assertion earned itself on the rebase: `released-to-set` arrived on main in #3916 while this
    branch was in flight, and the equality leg named the new member rather than passing over it.

    The equality assertion is the §🧾 pre-stated set: adding a word without a case below reds here."""
    assert si._A5_NON_RECORD_EVENTS == (
        "deferred-absent",
        "deferred-after-pause",
        "unreadable",
        "start-without-sync",
        "released-to-set",
    ), "the set is pre-stated; a new non-record word owes a case in the loop below"
    night = tmp_path / "2026-09-20"
    night.mkdir()
    (night / "LOSS-AUDIT.json").write_text(json.dumps({"clock_events": []}))
    for word in si._A5_NON_RECORD_EVENTS:
        _clocksync(
            tmp_path,
            [
                f"2026-09-20T23:10:00;Polar H10 02849638;a;{word};;attempt 1",
                "2026-09-20T23:20:00;Polar H10 02849638;a;resync-failed;;hard",
                "2026-09-20T23:30:00;Polar Sense 0C301E3F;a;resynced;;other device",
            ],
        )
        recs, _how = si.clock_records(
            str(night), H10["name"], str(night / f"{BASE}_ECG.txt"), T0, T0 + dt.timedelta(hours=8)
        )
        assert len(recs) == 1, f"`{word}` wrote nothing, the failure IS a record, the other device is not ours"


def test_a_MISSING_record_source_returns_None_rather_than_a_shorter_record_set(tmp_path):
    """§∅ and the 08-18 lesson in one: a record set that silently shrinks lets the tripwire fire on a step
    the box logged. An unreadable source stops it instead."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    p = str(night / f"{BASE}_ECG.txt")
    recs, why = si.clock_records(str(night), H10["name"], p, T0, T0 + dt.timedelta(hours=8))
    assert recs is None and "absent or unreadable" in why
    (night / "LOSS-AUDIT.json").write_text(json.dumps({"journal": "read"}))
    recs, why = si.clock_records(str(night), H10["name"], p, T0, T0 + dt.timedelta(hours=8))
    assert recs is None and "predates the clock-event record" in why
    (night / "LOSS-AUDIT.json").write_text(json.dumps({"clock_events": None}))
    recs, why = si.clock_records(str(night), H10["name"], p, T0, T0 + dt.timedelta(hours=8))
    assert recs is None and "journalctl was unavailable" in why


def test_the_JOURNAL_half_of_the_record_set_excuses_a_step_and_respects_the_device(tmp_path):
    """The other two sources are files beside the night; this is the one that had to be carried there by
    the audit. A line that names ANOTHER device is not this device's record; one that names none is."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    at = (T0 + dt.timedelta(minutes=5)).isoformat(timespec="seconds")
    (night / "LOSS-AUDIT.json").write_text(
        json.dumps(
            {
                "clock_events": [
                    {"at": at, "phrase": "device clock JUMPED", "devices": ["Polar Sense 0C301E3F"]},
                    {"at": "not-a-stamp", "phrase": "re-sync busy", "devices": []},
                    {"at": (T0 + dt.timedelta(days=3)).isoformat(), "phrase": "re-sync busy", "devices": []},
                    {"at": at, "phrase": "off host (tolerance", "devices": []},
                ]
            }
        )
    )
    recs, _how = si.clock_records(
        str(night), H10["name"], str(night / f"{BASE}_ECG.txt"), T0, T0 + dt.timedelta(hours=8)
    )
    assert recs == [(T0 + dt.timedelta(minutes=5)).timestamp() * 1000.0], (
        "the other device's line, the unplaceable one and the one outside the interval are all excluded"
    )


def _audit_with(night, records, addresses=None):
    night.mkdir(exist_ok=True)
    audit = {"clock_events": records}
    if addresses is not None:
        audit["device_addresses"] = addresses
    (night / "LOSS-AUDIT.json").write_text(json.dumps(audit))
    return str(night / f"{BASE}_ECG.txt")


def test_a_journal_record_that_names_only_an_ADDRESS_is_claimed_by_NO_device_and_the_count_is_stated(
    tmp_path,
):
    """🔴 THE THREE-SOURCE CLAIM HELD IN FORM AND NOT IN FACT. `loss_audit._device_keys` writes whichever
    identifier the log line carried, and most carry the address alone; this consumer holds a device NAME,
    so such a record matches nobody and is dropped for EVERY device. 113 of 115 in-window records on the
    capture host were in that state when this leg was written, while `how` still reported a read of all
    three sources. The record set does not change here — §∅: reduced coverage annotates."""
    night = tmp_path / "2026-09-20"
    at = (T0 + dt.timedelta(minutes=5)).isoformat(timespec="seconds")
    p = _audit_with(night, [{"at": at, "phrase": "device clock JUMPED", "devices": ["AA:BB:CC:DD:EE:FF"]}])
    recs, how = si.clock_records(str(night), H10["name"], p, T0, T0 + dt.timedelta(hours=8))
    assert recs == [], "an audit written before the binding leaves the record claimable by nobody"
    assert how == (
        "seam sidecar + journal clock events (1 of 1 in-window records name only an address and this "
        "night records no address for the device) + CLOCKSYNC.csv"
    ), "a substring match reads '-1 of 1' as a hit, so the whole string is asserted"


def test_a_journal_record_naming_ANOTHER_devices_name_is_dropped_without_being_counted(tmp_path):
    """The annotation exists to separate two drops that look alike. A record naming another device's NAME
    belongs to that device and is working as designed; one naming only an address belongs to nobody. A
    count that conflated them would report a defect on every night that has two devices."""
    night = tmp_path / "2026-09-20"
    at = (T0 + dt.timedelta(minutes=5)).isoformat(timespec="seconds")
    p = _audit_with(night, [{"at": at, "phrase": "re-sync busy", "devices": ["Polar Sense SPARE"]}])
    recs, how = si.clock_records(str(night), H10["name"], p, T0, T0 + dt.timedelta(hours=8))
    assert recs == []
    assert how == "seam sidecar + journal clock events + CLOCKSYNC.csv", (
        "another device's record is not this source failing to match, so the string stays unannotated"
    )


def test_an_address_only_record_OUTSIDE_the_worn_interval_is_not_counted(tmp_path):
    """The window filter is not the defect. A record the night never covers was never this device's to
    claim, so counting it would overstate the matched-out share on every short wear."""
    night = tmp_path / "2026-09-20"
    out_of_window = (T0 + dt.timedelta(days=3)).isoformat(timespec="seconds")
    p = _audit_with(night, [{"at": out_of_window, "phrase": "device clock JUMPED", "devices": ["AA:BB:CC:DD:EE:FF"]}])
    recs, how = si.clock_records(str(night), H10["name"], p, T0, T0 + dt.timedelta(hours=8))
    assert recs == [] and how == "seam sidecar + journal clock events + CLOCKSYNC.csv"


def test_the_matched_out_COUNTS_accumulate_and_the_whole_string_is_asserted(tmp_path):
    """🔴 ONE RECORD PER COUNTER CANNOT SEE EITHER COUNTER ACCUMULATE: `= 1` reads exactly like `+= 1`
    there, and `-= 1` hides behind a substring match because "-1 of 1" contains "1 of 1". The first cut of
    this leg carried one excluded record and one address-only record, and the diff-scoped mutation gate on
    #4094 proved it blind — mutants 64 and 81 survived it. So each counter now gets TWO records, and the
    whole `how` string is asserted by equality. A fifth record names another device, which the window
    counts and neither matched-out share does."""
    night = tmp_path / "2026-09-20"
    ats = [(T0 + dt.timedelta(minutes=m)).isoformat(timespec="seconds") for m in (5, 6, 7, 8, 9)]
    p = _audit_with(
        night,
        [
            {"at": ats[0], "phrase": "device clock unreadable", "devices": ["AA:BB:CC:DD:EE:FF"]},
            {"at": ats[1], "phrase": "device clock unreadable", "devices": ["11:22:33:44:55:66"]},
            {"at": ats[2], "phrase": "device clock JUMPED", "devices": ["11:22:33:44:55:66"]},
            {"at": ats[3], "phrase": "re-sync busy", "devices": ["99:88:77:66:55:44"]},
            {"at": ats[4], "phrase": "re-sync busy", "devices": ["Polar Sense SPARE"]},
        ],
    )
    recs, how = si.clock_records(str(night), H10["name"], p, T0, T0 + dt.timedelta(hours=8))
    assert recs == [], "no record names this device, so the set is unchanged and only `how` moves"
    assert how == (
        "seam sidecar + journal clock events (2 of 5 in-window records name only an address and this "
        "night records no address for the device; 2 of 5 in-window records carry an event that wrote no "
        "clock) + CLOCKSYNC.csv"
    ), "each count accumulates on its own note, and equality sees a sign flip a substring match would not"


def test_a_record_naming_ONLY_this_devices_ADDRESS_is_claimed(tmp_path):
    """🔴 THE LEG THE OWNER RULED FOR, 2026-10-28: a record matches by name OR by address. 113 of
    115 in-window records over 70 audits on the capture host named an address alone, so this is where the
    journal source stops reaching neither arm."""
    night = tmp_path / "2026-09-20"
    at = T0 + dt.timedelta(minutes=5)
    p = _audit_with(
        night,
        [
            {
                "at": at.isoformat(timespec="seconds"),
                "phrase": "device clock JUMPED",
                "devices": ["AA:BB:CC:DD:EE:FF"],
            }
        ],
        {H10["name"]: "AA:BB:CC:DD:EE:FF"},
    )
    recs, how = si.clock_records(str(night), H10["name"], p, T0, T0 + dt.timedelta(hours=8))
    assert recs == [at.timestamp() * 1000.0], "the night's own binding names the address as this device's"
    assert how == "seam sidecar + journal clock events + CLOCKSYNC.csv", (
        "a claimed record is not reduced coverage, so the string carries no note"
    )


def test_the_NAME_still_claims_a_record_when_the_night_records_an_address(tmp_path):
    """Both identifiers, not the address in place of the name. Two of the 115 records named a name, and
    they have to keep arriving."""
    night = tmp_path / "2026-09-20"
    at = T0 + dt.timedelta(minutes=7)
    p = _audit_with(
        night,
        [{"at": at.isoformat(timespec="seconds"), "phrase": "re-sync busy", "devices": [H10["name"]]}],
        {H10["name"]: "AA:BB:CC:DD:EE:FF"},
    )
    recs, _how = si.clock_records(str(night), H10["name"], p, T0, T0 + dt.timedelta(hours=8))
    assert recs == [at.timestamp() * 1000.0]


def test_ANOTHER_devices_ADDRESS_is_dropped_and_reads_as_no_defect(tmp_path):
    """With the binding in hand, an address this device does not hold belongs to another device, exactly
    as another device's NAME does. Counting it would report a defect on every two-device night."""
    night = tmp_path / "2026-09-20"
    at = (T0 + dt.timedelta(minutes=5)).isoformat(timespec="seconds")
    p = _audit_with(
        night,
        [{"at": at, "phrase": "device clock JUMPED", "devices": ["11:22:33:44:55:66"]}],
        {H10["name"]: "AA:BB:CC:DD:EE:FF"},
    )
    recs, how = si.clock_records(str(night), H10["name"], p, T0, T0 + dt.timedelta(hours=8))
    assert recs == []
    assert how == "seam sidecar + journal clock events + CLOCKSYNC.csv"


def test_the_CSV_EXCLUSION_WINS_over_a_record_that_names_this_device(tmp_path):
    """🔴 OWNER RULING 2026-10-28, and the half the two vocabularies disagreed about.
    `_A5_NON_RECORD_EVENTS` excludes `unreadable` on the CSV side while `loss_audit.CLOCK_EVENT_PHRASES`
    admits `device clock unreadable`, so admitting the address match alone would have re-admitted through
    the journal the event the CSV drops. The line names this device outright and is still no record."""
    night = tmp_path / "2026-09-20"
    at = (T0 + dt.timedelta(minutes=5)).isoformat(timespec="seconds")
    p = _audit_with(
        night,
        [{"at": at, "phrase": "device clock unreadable", "devices": [H10["name"]]}],
        {H10["name"]: "AA:BB:CC:DD:EE:FF"},
    )
    recs, how = si.clock_records(str(night), H10["name"], p, T0, T0 + dt.timedelta(hours=8))
    assert recs == [], "the exclusion wins over the match, so neither arm sees it"
    assert how == (
        "seam sidecar + journal clock events (1 of 1 in-window records carry an event that wrote no "
        "clock) + CLOCKSYNC.csv"
    )


def test_a_NULL_address_in_the_binding_reads_like_no_binding_at_all(tmp_path):
    """A device the config gives no address keeps a null rather than dropping out of the map (∅), and the
    consumer must read that as the name-only match rather than as an address it can compare."""
    night = tmp_path / "2026-09-20"
    at = (T0 + dt.timedelta(minutes=5)).isoformat(timespec="seconds")
    p = _audit_with(
        night,
        [{"at": at, "phrase": "device clock JUMPED", "devices": ["AA:BB:CC:DD:EE:FF"]}],
        {H10["name"]: None},
    )
    recs, how = si.clock_records(str(night), H10["name"], p, T0, T0 + dt.timedelta(hours=8))
    assert recs == []
    assert how == (
        "seam sidecar + journal clock events (1 of 1 in-window records name only an address and this "
        "night records no address for the device) + CLOCKSYNC.csv"
    )


def test_the_exclusion_list_is_authored_ONCE_and_both_tuples_project_it():
    """ONE LIST FOR BOTH ARMS (owner ruling 2026-10-28). The CSV words keep their order, the only paired
    phrase is the one the journal admitted while the CSV excluded it, and a phrase the journal never reads
    could never be excluded here."""
    import loss_audit

    assert si._A5_NON_RECORD_EVENTS == tuple(word for word, _phrase in si._A5_RECORD_EXCLUSIONS)
    assert si._A5_NON_RECORD_PHRASES == frozenset({"device clock unreadable"})
    assert dict(si._A5_RECORD_EXCLUSIONS)["unreadable"] == "device clock unreadable"
    assert set(si._A5_NON_RECORD_PHRASES) <= set(loss_audit.CLOCK_EVENT_PHRASES)


def test_an_UNREADABLE_clocksync_stops_the_record_set_rather_than_shortening_it(tmp_path):
    night = tmp_path / "2026-09-20"
    night.mkdir()
    (night / "LOSS-AUDIT.json").write_text(json.dumps({"clock_events": []}))
    (night / "CLOCKSYNC.csv").mkdir()  # present, and not a file we can read
    recs, why = si.clock_records(
        str(night), H10["name"], str(night / f"{BASE}_ECG.txt"), T0, T0 + dt.timedelta(hours=8)
    )
    assert recs is None and "unreadable" in why


def test_a_night_folder_that_is_not_a_date_still_reads_its_own_clocksync(tmp_path):
    """There is no neighbouring date to compute, and that is not an error — the night's own file counts."""
    night = tmp_path / "not-a-date"
    night.mkdir()
    (night / "LOSS-AUDIT.json").write_text(json.dumps({"clock_events": []}))
    (night / "CLOCKSYNC.csv").write_text(
        "Phone timestamp;device;address;event;skew_sec;detail\n"
        "2026-09-20T23:05:00;Polar H10 02849638;a;resynced;1.0;watchdog\n"
        "short;row\n"
    )
    recs, _why = si.clock_records(
        str(night), H10["name"], str(night / f"{BASE}_ECG.txt"), T0, T0 + dt.timedelta(hours=8)
    )
    assert len(recs) == 1


def test_too_few_anchors_is_left_to_the_band_to_say_once(tmp_path):
    assert si.unrecorded_shift({"anchors": [(0.0, 0.0), (1.0, 1.0)]}, [], 2.0) is None


def test_the_TRIPWIRE_reaches_the_TIMEBASE_BAND_and_not_only_the_detector(tmp_path):
    """End to end: a planted unrecorded step makes the night's timebase band UNKNOWN with the tripwire's
    own words, rather than the detector saying so to nobody."""
    (tmp_path / f"{BASE}_ECG.txt").write_text(_axis(step_ms=4000.0))
    _seams(tmp_path)
    _runs(tmp_path, "ECG")
    _runs(tmp_path, "ACC")
    # The worn interval has to COVER the step, or the band never looks at it — the default fixture ends
    # at 23:03 and the step is planted at 23:05.
    _audit(tmp_path, clock_events=(), end="2026-09-20T23:10:00")
    tb = _bands(tmp_path)[H10["name"]]["bands"]["timebase"]
    assert tb["status"] == "UNKNOWN" and "unrecorded-shift-candidate" in tb["reason"]


def test_a_clocksync_row_that_is_unplaceable_or_outside_the_interval_is_not_a_record(tmp_path):
    """§∅ again, one layer down: a row whose stamp cannot be parsed places no event, and one outside the
    worn interval is not evidence about the stretch being judged. Neither may excuse a candidate."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    (night / "LOSS-AUDIT.json").write_text(json.dumps({"clock_events": []}))
    (night / "CLOCKSYNC.csv").write_text(
        "Phone timestamp;device;address;event;skew_sec;detail\n"
        "not-a-stamp;Polar H10 02849638;a;resynced;;unplaceable\n"
        "2026-09-19T12:00:00;Polar H10 02849638;a;resynced;;the day before\n"
        "2026-09-20T23:05:00;Polar H10 02849638;a;resynced;;inside\n"
    )
    recs, _why = si.clock_records(
        str(night), H10["name"], str(night / f"{BASE}_ECG.txt"), T0, T0 + dt.timedelta(hours=8)
    )
    assert recs == [(T0 + dt.timedelta(minutes=5)).timestamp() * 1000.0]


def test_a_step_ACROSS_a_segment_split_is_not_one_axis_and_is_not_measured(tmp_path):
    """A re-anchor wider than `A5_REANCHOR_S` ends the segment, so no vantage has one level before the
    hole and the other after it. That is the point of splitting: the two stretches are not one clock, and
    a persistence taken across them would be the difference between two different axes."""
    ms = 1_000.0
    anchors = [(i * ms, i * ms) for i in range(0, 120)]  # 0–119 s
    anchors += [(i * ms, i * ms - 4000.0) for i in range(180, 400)]  # a 60 s hole, then a 4 s step
    out = si.unrecorded_shift({"anchors": anchors, "row_bins": {}, "gaps": [], "last_row_ms": 399 * ms}, [], None)
    assert out is None, "neither side of the hole offers a vantage with both windows populated"


# ── §A5 at the EDGES: the pre-stated constants, one test per boundary ───────────────────────────────
#
# These build the `scan` dict DIRECTLY rather than writing a stream and measuring it. That is the point:
# `residual_scan` adds device jitter, BLE batching and float conversion between the plant and the level
# the tripwire reads, so a file-driven test cannot place a residual at EXACTLY `A5_STEP_MS` or a window
# edge on EXACTLY an anchor — and a boundary nothing sits on is a boundary no test can hold. The
# file-driven tests above own the integration; these own the arithmetic.

A5_T0_MS = T0.timestamp() * 1000.0


def _scan(levels, *, spacing_ms=1000.0, span_s=400.0, rate=2.0, gaps=(), last=None, rows_hz=None):
    """A synthetic residual axis. `levels` is a list of `(from_s, residual_ms)` steps, applied in order;
    the residual at an anchor is the last level whose `from_s` it has reached.

    The first anchor's residual is subtracted from every anchor by `unrecorded_shift` itself, so
    `levels` must start at 0.0 ms for the numbers here to be the numbers the tripwire sees — asserted,
    not assumed."""
    assert levels[0][1] == 0.0, "the first level is the origin and the origin is subtracted"
    n = int(span_s * 1000.0 / spacing_ms) + 1
    anchors, times = [], []
    for i in range(n):
        t = A5_T0_MS + i * spacing_ms
        r = 0.0
        for frm, lvl in levels:
            if t >= A5_T0_MS + frm * 1000.0:
                r = lvl
        anchors.append((t, t - r))  # residual = host - device = r
        times.append(t)
    # Delivered rows at exactly the nominal rate over every bin the axis spans, so Guard 1 passes unless
    # a test says otherwise. `_rows_in` sums the bins that EXIST, so the grid must cover the windows.
    hz = rows_hz if rows_hz is not None else rate
    b0 = int((A5_T0_MS - 200_000) // si.A5_BIN_MS)
    b1 = int((A5_T0_MS + span_s * 1000.0 + 200_000) // si.A5_BIN_MS)
    row_bins = {b: int(hz * si.A5_BIN_S) for b in range(b0, b1 + 1)}
    return {
        "anchors": anchors,
        "drawn_share": 0.1,
        "reason": None,
        "row_bins": row_bins,
        "gaps": list(gaps),
        "last_row_ms": times[-1] + 200_000 if last is None else last,
    }


def _at(sec):
    """The rendered `%H:%M:%S` of `sec` seconds after the axis origin — what the message must name."""
    return f"{dt.datetime.fromtimestamp(A5_T0_MS / 1000.0 + sec):%H:%M:%S}"


def test_a_persistence_of_EXACTLY_A5_STEP_MS_fires_and_the_REASON_IS_ASSERTED_WHOLE(tmp_path):
    """`abs(p) >= A5_STEP_MS` is INCLUSIVE, and 1000.0 ms is the pre-stated bound — so a shift of exactly
    one second is a finding and the next one down is not.

    The reason is asserted WHOLE, not by fragment. A `match=`/`in` on part of a message leaves every
    mutation of the rest alive: the magnitude's divisor, the instant's divisor and the wording are all
    inside this one f-string, and only the whole string holds all three."""
    out = si.unrecorded_shift(_scan([(0.0, 0.0), (200.0, si.A5_STEP_MS)]), [], 2.0)
    assert out is not None, "a shift of exactly A5_STEP_MS is at the bound, and the bound is inclusive"
    assert out["status"] == "UNKNOWN"
    assert out["reason"] == (
        f"unrecorded-shift-candidate — +1 s persistent shift at {_at(200.0)}, "
        "with no record in any of the three sources"
    )


def test_a_persistence_ONE_MILLISECOND_under_the_bound_is_not_a_candidate(tmp_path):
    """The other side of the same edge — without it, "inclusive" is untested in the only direction that
    distinguishes it from "any shift at all"."""
    assert si.unrecorded_shift(_scan([(0.0, 0.0), (200.0, si.A5_STEP_MS - 1.0)]), [], 2.0) is None


def test_a_NEGATIVE_shift_whose_AFTER_level_is_EXACTLY_ZERO_is_still_a_shift(tmp_path):
    """§∅ in the small: the level after the step is 0.0 ms, which is a MEASURED level and not an absent
    one. `(after or 0.0)` must not read a measured zero as missing — a residual that returns exactly to
    its origin is the most ordinary thing a negative step can do."""
    # The rise to 1000 ms sits at 20 s, inside the first before-window: the earliest vantage is at
    # +90 s and its before-window already reads 1000, so the rise is never a candidate and the FALL is
    # the only one. Without that, the two are equally strong and the earlier one wins on its own merits.
    out = si.unrecorded_shift(_scan([(0.0, 0.0), (20.0, 1000.0), (250.0, 0.0)]), [], 2.0)
    assert out is not None
    assert out["reason"] == (
        f"unrecorded-shift-candidate — -1 s persistent shift at {_at(250.0)}, "
        "with no record in any of the three sources"
    )


def test_TWO_EQUALLY_STRONG_shifts_report_the_EARLIER_INSTANT(tmp_path):
    """A tie must resolve one way and the earlier instant is the one worth reviewing: it is where the axis
    first stopped describing one clock. `abs(p) > abs(best_p)` keeps the FIRST of equal candidates; `>=`
    would silently report the last, and within one plateau both read the same instant, so only two
    separate steps can tell them apart.

    480 s apart, which is deliberate: one vantage reaches from −90 s to +120 s, so steps closer than
    210 s share a window and the windowed difference then reports a COMBINATION of the two rather than
    either (measured here: 120 s and 260 s apart gave +2.25 s, the mean of 1500 and 3000, from a vantage
    whose after-window straddled the second step exactly in half). That is a property of the windowed
    method, not of the tie-break, and this test is about the tie-break."""
    out = si.unrecorded_shift(_scan([(0.0, 0.0), (120.0, 1500.0), (600.0, 3000.0)], span_s=800.0), [], 2.0)
    assert out is not None
    assert out["reason"] == (
        f"unrecorded-shift-candidate — +1.5 s persistent shift at {_at(120.0)}, "
        "with no record in any of the three sources"
    ), "the EARLIER of two equally strong shifts"


def test_the_EARLIEST_and_LATEST_USABLE_VANTAGE_are_both_evaluated(tmp_path):
    """`t < lo or t > hi` excludes the vantages whose windows fall outside the segment, and both ends are
    USABLE: at `lo` the before-window's far edge is the segment's first anchor, at `hi` the after-window's
    far edge is its last. One anchor per `A5_BIN_S` makes the count the vantage count, so excluding
    either end shows up as a number rather than as nothing at all."""
    scan = _scan([(0.0, 0.0), (200.0, 4000.0)], spacing_ms=si.A5_BIN_MS, span_s=400.0)
    out = si.unrecorded_shift(scan, [], 2.0)
    assert out is not None
    # lo = first + 90 s, hi = last − 120 s, inclusive at both ends, one anchor every 10 s:
    assert out["vantages"] == int((400.0 - 90.0 - 120.0) / si.A5_BIN_S) + 1 == 20


def test_the_VANTAGES_are_ONE_PER_BIN_even_when_the_ANCHORS_are_denser(tmp_path):
    """The dedup, stated as a number over a grid ten times finer than the bin. This is the one thing the
    dedup changes: `_win_median` bisects, so a mutant that defeats it evaluates every anchor, returns the
    same verdict and finishes just as fast (`x_unrecorded_shift__mutmut_77` on run 36651159596)."""
    dense = _scan([(0.0, 0.0), (200.0, 4000.0)], spacing_ms=1000.0, span_s=400.0)
    coarse = _scan([(0.0, 0.0), (200.0, 4000.0)], spacing_ms=si.A5_BIN_MS, span_s=400.0)
    a, b = si.unrecorded_shift(dense, [], 2.0), si.unrecorded_shift(coarse, [], 2.0)
    assert a is not None and b is not None
    assert a["vantages"] == b["vantages"] == 20, "ten times the anchors, the same grid"
    assert a["reason"] == b["reason"]


def test_the_FIRST_ANCHOR_of_a_segment_BELONGS_to_it(tmp_path):
    """The segment is seeded with `pts[0]`, so the earliest usable vantage is measured from the axis's own
    first anchor. Seeding with `pts[1]` instead loses one anchor and one bin of eligibility — invisible in
    the verdict, visible in the count."""
    scan = _scan([(0.0, 0.0), (200.0, 4000.0)], spacing_ms=si.A5_BIN_MS, span_s=400.0)
    out = si.unrecorded_shift(scan, [], 2.0)
    assert out["vantages"] == 20
    dropped = dict(scan, anchors=scan["anchors"][1:])
    assert si.unrecorded_shift(dropped, [], 2.0)["vantages"] == 19, "one anchor fewer IS one vantage fewer"


def test_EVERY_CONSECUTIVE_PAIR_decides_the_SEGMENT_SPLIT(tmp_path):
    """A re-anchor wider than `A5_REANCHOR_S` splits the axis, and the split is decided on ADJACENT pairs.
    Comparing every other pair instead both misses a split and drops an anchor; here the gap sits between
    the second and third anchors, where only an adjacent comparison can see it."""
    scan = _scan([(0.0, 0.0), (200.0, 4000.0)], spacing_ms=si.A5_BIN_MS, span_s=400.0)
    a = list(scan["anchors"])
    shifted = [(t + 70_000.0, d + 70_000.0) for t, d in a[2:]]  # a 70 s re-anchor after the 2nd anchor
    out = si.unrecorded_shift(dict(scan, anchors=a[:2] + shifted, last_row_ms=shifted[-1][0] + 200_000), [], 2.0)
    assert out is not None, "the second segment is long enough to carry the step"
    # The two-anchor head cannot host a vantage at all, so the count is the TAIL segment's alone: it spans
    # 400 − 20 = 380 s and loses the two window widths.
    assert out["vantages"] == int((380.0 - 90.0 - 120.0) / si.A5_BIN_S) + 1 == 18


def test_GUARD_2_fires_on_the_END_OF_THE_STREAM_ALONE_with_no_gap_recorded(tmp_path):
    """The two arms of Guard 2 are separate facts. A night can end cleanly — no host gap anywhere — and
    still leave an after-window that runs off the end of the data, and `last_row_ms` is the only thing
    that says so. With `gaps` empty, this is the only arm that can fire."""
    scan = _scan([(0.0, 0.0), (200.0, 4000.0)])
    at_ms = A5_T0_MS + 200_000.0
    ends_early = dict(scan, gaps=[], last_row_ms=at_ms + si.A5_AFTER_MS[1] + si.A5_GAP_NEAR_MS - 1.0)
    out = si.unrecorded_shift(ends_early, [], 2.0)
    assert out is not None and "persistence across a gap" in out["reason"], out
    flowing = dict(scan, gaps=[], last_row_ms=at_ms + si.A5_AFTER_MS[1] + si.A5_GAP_NEAR_MS)
    assert "unrecorded-shift-candidate" in si.unrecorded_shift(flowing, [], 2.0)["reason"], "at the bound it flows"


def test_GUARD_1_is_INCLUSIVE_at_its_TOLERANCE_and_states_the_RATE_IT_MEASURED(tmp_path):
    """`> A5_RATE_TOL` is strict, so a window exactly 10 % off nominal is NOT a latency regime — the
    tolerance is the width of the band that counts as nominal, not the first value outside it. And the
    refusal must quote the rate it measured, which is rows DIVIDED by seconds."""
    at_s = 200.0
    # 11 Hz AGAINST A NOMINAL 10, and the numbers are chosen for BINARY EXACTNESS, not for realism:
    # `abs(11.0 - 10.0) / 10.0` is `1.0 / 10.0`, which IS the double that `A5_RATE_TOL = 0.10` denotes,
    # so the comparison sits exactly on the bound. The obvious plant — 1.8 Hz against 2 — computes
    # 0.09999999999999998 and lands INSIDE the band whichever way the operator points, which is a
    # boundary test that tests no boundary.
    assert abs(11.0 - 10.0) / 10.0 == si.A5_RATE_TOL, "the plant must be bit-exactly ON the bound"
    edge = _scan([(0.0, 0.0), (at_s, 4000.0)], rows_hz=11.0)
    assert "unrecorded-shift-candidate" in si.unrecorded_shift(edge, [], 10.0)["reason"], "10 % off is nominal"
    over = _scan([(0.0, 0.0), (at_s, 4000.0)], rows_hz=11.1)
    out = si.unrecorded_shift(over, [], 10.0)
    assert out["reason"] == (
        f"latency regime — the before window delivered 11.1 rows/s against a nominal 10 Hz, so "
        f"+4 s persistent shift at {_at(at_s)} is a delivery backlog and not a step"
    )


def test_the_MS_CONSTANTS_ARE_the_briefs_SECONDS_and_nothing_else(tmp_path):
    """The second-to-millisecond conversions are named once, so their values are stated once here rather
    than re-derived at eight call sites. §A5's windows are −90..−30 s before and +60..+120 s after."""
    assert si.A5_BEFORE_MS == (-90_000.0, -30_000.0)
    assert si.A5_AFTER_MS == (60_000.0, 120_000.0)
    assert si.A5_REANCHOR_MS == 60_000.0
    assert si.A5_GAP_NEAR_MS == 10_000.0
    assert si.A5_RECORD_NEAR_MS == 300_000.0
    assert si.A5_GAP_FLOOR_MS == 2_000.0
    assert si.A5_BIN_MS == 10_000


def test_an_EMPTY_WINDOW_has_NO_MEDIAN_and_says_so_rather_than_returning_zero(tmp_path):
    """`_win_median`'s stated contract, tested where the contract lives. §∅ in the small: an unmeasured
    level is absent, and a persistence computed from a fabricated 0.0 would be the difference between a
    real level and a fiction.

    TESTED DIRECTLY, because `unrecorded_shift` cannot produce an empty window — the segments are split
    at anchor gaps WIDER than the window, so a gap able to empty one has already ended the segment. The
    guard is still the function's promise to every other caller, and `j > i` is the whole of it."""
    times = [1000.0, 2000.0, 3000.0]
    vals = [10.0, 20.0, 30.0]
    assert si._win_median(times, vals, 1000.0, 3001.0) == 20.0
    assert si._win_median(times, vals, 1200.0, 1900.0) is None, "a window between two anchors holds none"
    assert si._win_median(times, vals, 2000.0, 2000.0) is None, "a window of zero width holds none"
    assert si._win_median(times, vals, 4000.0, 5000.0) is None, "past the last anchor"
    assert si._win_median([], [], 0.0, 1.0) is None, "no anchors at all"
    # HALF-OPEN, which is what makes the zero-width case empty rather than one-sided.
    assert si._win_median(times, vals, 2000.0, 3000.0) == 20.0
    assert si._win_median(times, vals, 2001.0, 3001.0) == 30.0


def test_the_CROSSING_is_the_FIRST_ANCHOR_AT_OR_PAST_HALF_the_persistence(tmp_path):
    """HALF is pre-stated, and the reason is in `_a5_crossing`'s docstring: a real transition is not
    instantaneous, and the residual crosses the MIDPOINT once while it may approach the far level
    asymptotically or overshoot it. A third of the way is not the midpoint, and an anchor sitting exactly
    ON the midpoint has crossed it."""
    t = [float(i) * 1000.0 for i in range(10)]
    #            0    1    2    3      4      5       6       7       8       9
    vals = [0.0, 0.0, 0.0, 0.0, 400.0, 500.0, 1000.0, 1000.0, 1000.0, 1000.0]
    # Vantage 4000 puts the before-window's end (vantage − 30 s) before every anchor, so the search runs
    # from the first: the midpoint of a +1000 ms step is 500, and anchor 5 is the first AT it.
    assert si._a5_crossing(t, vals, 34_000.0, 1000.0) == 5000.0, "at the midpoint counts as crossed"
    # A THIRD would have taken anchor 4 — 400 is past 333 and short of 500.
    assert 400.0 > 1000.0 / 3.0 and 400.0 < 1000.0 / 2.0, "the plant separates the half from the third"
    down = [1000.0, 1000.0, 1000.0, 1000.0, 600.0, 500.0, 0.0, 0.0, 0.0, 0.0]
    assert si._a5_crossing(t, down, 34_000.0, -1000.0) == 5000.0, "and the same on the way down"


def test_the_CROSSING_SEARCH_STARTS_at_the_BEFORE_WINDOWS_END(tmp_path):
    """`bisect_left(times, lo)` is not only an optimisation: the level BEFORE the step may already have
    sat at or past the midpoint earlier in the segment, and scanning from the segment's first anchor
    would then name that earlier instant instead of the transition. `times[None:]` is the whole list, so
    the mutant that drops the bisect reads as a scan from the start."""
    t = [float(i) * 10_000.0 for i in range(20)]
    # A spike to the far level at anchor 1, long before the real transition at anchor 15. The vantage's
    # before-window ends at anchor 12, so the search must not see the spike.
    vals = [0.0] * 20
    vals[1] = 1000.0
    for i in range(15, 20):
        vals[i] = 1000.0
    at = si._a5_crossing(t, vals, t[15] + si.A5_BEFORE_MS[1] * -1.0 + 0.0, 1000.0)
    assert at == t[15], f"the transition, not the earlier spike at {t[1]}"


def test_a_HOST_GAP_of_EXACTLY_the_FLOOR_is_not_a_gap(tmp_path):
    """`A5_GAP_FLOOR_S` is the width at which a host gap becomes worth recording for Guard 2, and the
    comparison is strict: exactly 2.000 s is the last width that is not one."""
    hdr = "Phone timestamp;sensor timestamp [ns];ecg\n"

    def axis(gap_ms):
        rows = []
        for i in range(40):
            sec = i * 1.0 + (gap_ms / 1000.0 if i >= 20 else 0.0)
            h = T0 + dt.timedelta(seconds=sec)
            rows.append(f"{h:%Y-%m-%dT%H:%M:%S}.{h.microsecond // 1000:03d};{int(sec * 1e9) + (i * 37) % 101};1")
        p = tmp_path / f"{BASE}_ECG.txt"
        p.write_text(hdr + "\n".join(rows) + "\n")
        return si.residual_scan(str(p), None, None)["gaps"]

    # The row cadence is 1 s, so a planted shift of `gap_ms − 1000` makes the gap exactly `gap_ms`.
    assert axis(1000.0) == [], "the 2.000 s gap is exactly the floor, and the floor is not crossed"
    assert len(axis(1001.0)) == 1, "one millisecond more IS a gap"


def test_the_DELIVERY_BINS_COUNT_FROM_ZERO(tmp_path):
    """`row_bins.get(b, 0) + 1` — the first row in a bin makes the count 1, not 2. Guard 1 divides this
    count by the bin span to get a delivery rate, so a default of 1 inflates every bin that holds few
    rows and would read a healthy stream as delivering faster than nominal."""
    hdr = "Phone timestamp;sensor timestamp [ns];ecg\n"
    rows = []
    for i in range(20):  # 2 Hz over 9.5 s: one 10 s bin, exactly 20 rows
        h = T0 + dt.timedelta(seconds=i * 0.5)
        rows.append(f"{h:%Y-%m-%dT%H:%M:%S}.{h.microsecond // 1000:03d};{int(i * 0.5 * 1e9) + (i * 37) % 101};1")
    p = tmp_path / f"{BASE}_ECG.txt"
    p.write_text(hdr + "\n".join(rows) + "\n")
    bins = si.residual_scan(str(p), None, None)["row_bins"]
    # T0 is 23:00:00, so the 10 s span lands wholly inside one bin — 20 rows, not 21.
    assert sorted(bins.values()) == [20], bins
    assert si._rows_in(bins, T0.timestamp() * 1000.0, T0.timestamp() * 1000.0 + 9_500.0) == (20, si.A5_BIN_S)
    assert sum(bins.values()) == 20, "the count is the rows, and the first row in a bin makes it 1"


def test_a_RATE_of_EXACTLY_ONE_HERTZ_is_a_rate_and_a_rate_of_ZERO_is_not(tmp_path):
    """`seam_rate` reads the negotiated rate the sidecar recorded. `> 0` is the whole test: a rate of
    exactly 1 Hz is a rate (it is the O2Ring's own declared rate, and rejecting it would send every ring
    night down the no-rate path), while 0 Hz is the absence of one and must read as absent, never as
    zero (§∅)."""
    p = tmp_path / f"{BASE}_ECG.txt"

    def rate(text):
        (tmp_path / f"{BASE}_ECGSEAMS.txt").write_text(text)
        return si.seam_rate(str(p))

    assert rate("# pmd stream=ecg negotiated=yes rate=1 offered=1\n") == 1.0
    assert rate("# pmd stream=ecg negotiated=yes rate=130 offered=130\n") == 130.0
    # `negotiated=yes` deliberately: the regex requires it, so a `negotiated=no` line fails to match at
    # all and would test the regex rather than the `> 0` guard — a boundary test that tests no boundary.
    assert rate("# pmd stream=ecg negotiated=yes rate=0 offered=0\n") is None, "0 Hz is not a rate"
    assert rate("# final stream=ecg seams=0 examined=10\n") is None, "no pmd line at all"


def test_an_ABSENT_seam_sidecar_reads_as_NO_RATE_and_never_as_zero(tmp_path):
    """`seam_rate` answers None three ways, and this pins the one no test held: the sidecar the box
    never wrote.

    SOLID-NIGHT §A5's Guard 1 compares the rate rows arrived at against the rate THIS FILE was
    negotiated to, so the guard's denominator is a measured rate. A zero standing in for an absent
    sidecar would make every unnegotiated stream read as negotiated at 0 Hz, and the guard would
    compare against a rate no device ever agreed to (§∅).

    Row `2026-11-04-six-box-sidecar-readers-cite-no-absent-path-test`.
    """
    p = tmp_path / f"{BASE}_ECG.txt"
    assert not (tmp_path / f"{BASE}_ECGSEAMS.txt").exists()
    got = si.seam_rate(str(p))
    assert got is None, "no sidecar is no rate, and never the zero §A5 would read as a negotiation"

    # UNREADABLE, without monkeypatching open(): a directory where the sidecar belongs. The reader
    # catches OSError, and IsADirectoryError is one.
    (tmp_path / f"{BASE}_ECGSEAMS.txt").mkdir()
    assert si.seam_rate(str(p)) is None

    # The CONTROL: the same call reads a real rate once the sidecar is a file, so the two Nones above
    # are the absence and not a reader that answers None whatever it is handed.
    (tmp_path / f"{BASE}_ECGSEAMS.txt").rmdir()
    (tmp_path / f"{BASE}_ECGSEAMS.txt").write_text("# pmd stream=ecg negotiated=yes rate=130 offered=130\n")
    assert si.seam_rate(str(p)) == 130.0


def test_the_SEAM_RATE_READER_DECLARES_ITS_ENCODING(tmp_path):
    """`encoding="utf-8"` asserted on the CALL, not on a decoded byte: `-X warn_default_encoding` with
    `-W error::EncodingWarning` makes every `open()` that leaves `encoding` unset — or explicitly None —
    raise, so the assertion holds on a UTF-8 machine and a C-locale one alike.

    The in-process call first is NOT redundant: mutmut picks which tests to run for a mutant from
    COVERAGE, and a subprocess is invisible to the tracer, so without it this test never runs against
    the very mutants it kills."""
    import subprocess
    import sys

    p = tmp_path / f"{BASE}_ECG.txt"
    (tmp_path / f"{BASE}_ECGSEAMS.txt").write_text("# pmd stream=ecg negotiated=yes rate=2 offered=2\n")
    assert si.seam_rate(str(p)) == 2.0
    src = f"import solid_night_inputs as si\nassert si.seam_rate({str(p)!r}) == 2.0\n"
    r = subprocess.run(
        [sys.executable, "-X", "warn_default_encoding", "-W", "error::EncodingWarning", "-c", src],
        capture_output=True,
        text=True,
        cwd=str(si.__file__).rsplit("/", 1)[0],
    )
    assert r.returncode == 0, r.stderr


def test_a_CLOCKSYNC_ROW_AT_EITHER_END_of_the_worn_interval_is_INSIDE_it(tmp_path):
    """The interval is CLOSED at both ends. A clock-set logged at the instant the strap went on, or at
    the instant it came off, is a record of this night's axis — excluding it would leave the tripwire
    free to convict a step the box recorded, which is the 2026-08-18 mistake at one millisecond's
    remove."""
    start, end = T0, T0 + dt.timedelta(hours=1)
    _clocksync(
        tmp_path,
        [
            f"{start.isoformat(timespec='milliseconds')};H10-01;AA;resync;0.5;ok",
            f"{end.isoformat(timespec='milliseconds')};H10-01;AA;resync;0.5;ok",
            f"{(start - dt.timedelta(milliseconds=1)).isoformat(timespec='milliseconds')};H10-01;AA;resync;0;ok",
            f"{(end + dt.timedelta(milliseconds=1)).isoformat(timespec='milliseconds')};H10-01;AA;resync;0;ok",
        ],
    )
    got = si._clocksync_rows(str(tmp_path / "2026-09-20"), "H10-01", start, end)
    assert got == [start.timestamp() * 1000.0, end.timestamp() * 1000.0], "both ends in, both neighbours out"


def test_a_CLOCKSYNC_ROW_of_EXACTLY_FOUR_CELLS_is_read(tmp_path):
    """`len(cells) < 4` is the reader's own contract: the four cells it reads are the stamp, the device,
    the address and the event, so a row carrying exactly those is complete FOR THIS READER even though
    the writer's header names six. A row torn by a crash mid-append is the case that produces one, and
    dropping it would silently shrink the record set — which §∅ says must stop the tripwire, not shorten
    it."""
    at = T0 + dt.timedelta(minutes=5)
    p = tmp_path / "2026-09-20"
    p.mkdir()
    (p / "CLOCKSYNC.csv").write_text(
        "Phone timestamp;device;address;event;skew_sec;detail\n"
        f"{at.isoformat(timespec='milliseconds')};H10-01;AA;resync\n"
        f"{(at + dt.timedelta(minutes=1)).isoformat(timespec='milliseconds')};H10-01;AA\n"
    )
    got = si._clocksync_rows(str(p), "H10-01", None, None)
    assert got == [at.timestamp() * 1000.0], "four cells is a record; three is a row this reader cannot place"


def test_the_NIGHT_FOLDER_may_be_given_WITH_A_TRAILING_SLASH(tmp_path):
    """`night_dir.rstrip("/")` is why the next date's folder is found at all: `dirname` and `basename` of
    a path ending in `/` are the folder itself and the empty string, so without the strip the neighbour
    is looked for inside the night and the night's own name is not a date. An ordinary trailing slash is
    the input this handles, and a reader that drops it looks in the wrong place silently."""
    late = T0 + dt.timedelta(hours=5)  # 04:00 the next morning — the cross-midnight case
    _clocksync(tmp_path, [f"{late.isoformat(timespec='milliseconds')};H10-01;AA;resync;0.5;ok"], name="2026-09-21")
    for given in (str(tmp_path / "2026-09-20"), str(tmp_path / "2026-09-20") + "/"):
        got = si._clocksync_rows(given, "H10-01", None, None)
        assert got == [late.timestamp() * 1000.0], f"the next date's row, with the night given as {given!r}"


def test_the_CLOCKSYNC_READER_DECLARES_ITS_ENCODING(tmp_path):
    """`encoding="utf-8"` on the CALL, by the same lever and for the same reason as the seam readers'."""
    import subprocess
    import sys

    at = T0 + dt.timedelta(minutes=5)
    _clocksync(tmp_path, [f"{at.isoformat(timespec='milliseconds')};H10-01;AA;resync;0.5;ok"])
    night = str(tmp_path / "2026-09-20")
    assert si._clocksync_rows(night, "H10-01", None, None) == [at.timestamp() * 1000.0]
    src = (
        "import solid_night_inputs as si\n"
        f"got = si._clocksync_rows({night!r}, 'H10-01', None, None)\n"
        f"assert got == [{at.timestamp() * 1000.0!r}], got\n"
    )
    r = subprocess.run(
        [sys.executable, "-X", "warn_default_encoding", "-W", "error::EncodingWarning", "-c", src],
        capture_output=True,
        text=True,
        cwd=str(si.__file__).rsplit("/", 1)[0],
    )
    assert r.returncode == 0, r.stderr


def test_a_JOURNAL_CLOCK_EVENT_AT_EITHER_END_of_the_worn_interval_is_INSIDE_it(tmp_path):
    """The journal half of the record set, at the same closed edges as the CLOCKSYNC half. The two halves
    carry the same interval test and each needs its own plant: a test that only exercises one leaves the
    other's edges unmeasured."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    start, end = T0, T0 + dt.timedelta(hours=8)
    night.joinpath("LOSS-AUDIT.json").write_text(
        json.dumps(
            {
                "clock_events": [
                    {"at": start.isoformat(), "phrase": "device clock JUMPED", "devices": []},
                    {"at": end.isoformat(), "phrase": "device clock JUMPED", "devices": []},
                    {"at": (start - dt.timedelta(milliseconds=1)).isoformat(), "phrase": "re-sync busy", "devices": []},
                    {"at": (end + dt.timedelta(milliseconds=1)).isoformat(), "phrase": "re-sync busy", "devices": []},
                ]
            }
        )
    )
    recs, _how = si.clock_records(str(night), H10["name"], str(night / f"{BASE}_ECG.txt"), start, end)
    assert recs == [start.timestamp() * 1000.0, end.timestamp() * 1000.0], "both ends in, both neighbours out"


def test_a_RECORDED_SEAM_OUTSIDE_the_worn_interval_is_not_in_the_record_set(tmp_path):
    """`clock_records` forwards the interval to `recorded_seams`, and must: a seam recorded while nobody
    was wearing the strap splits no axis this night measured, so counting it as a record would excuse a
    step it has nothing to do with. Dropping the `start` on the way through is invisible unless a seam
    sits outside."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    night.joinpath("LOSS-AUDIT.json").write_text(json.dumps({"clock_events": []}))
    inside, outside = 5 * 60_000, 9 * 60 * 60_000  # +5 min, and +9 h — past an 8 h worn interval
    _seam_rows(night, [(inside, 2500.0), (outside, 2500.0)])
    p = str(night / f"{BASE}_ECG.txt")
    worn, _ = si.clock_records(str(night), H10["name"], p, T0, T0 + dt.timedelta(hours=8))
    assert worn == [(T0 + dt.timedelta(minutes=5)).timestamp() * 1000.0], "only the seam inside the interval"
    unbounded, _ = si.clock_records(str(night), H10["name"], p, None, None)
    assert len(unbounded) == 2, "with no interval stated, both seams are records — the control"


def test_a_step_the_CLOCKSYNC_SIDECAR_recorded_reaches_the_BAND_and_excuses_it(tmp_path):
    """🔴 THE RECORD SET MUST ARRIVE AT THE BAND, not just at the detector. `clock_records` filters both
    the journal's lines and the CLOCKSYNC rows BY DEVICE NAME, so whatever `timebase` hands it as the
    device decides whether those two sources match anything at all.

    This is the 2026-08-18 mistake at the top of the call chain: the night below has a step the box
    wrote down in `CLOCKSYNC.csv`, and a record set that cannot see that row convicts it as
    unrecorded. `test_the_JOURNAL_half_of_the_record_set_excuses_a_step_and_respects_the_device` makes
    the same point one layer down, against `clock_records` directly — which is exactly why it could not
    see this: the defect was in the ARGUMENT, not in the function."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    (night / f"{BASE}_ECG.txt").write_text(_axis(step_ms=4000.0))
    _seams(night)
    _runs(night, "ECG")
    _runs(night, "ACC")
    _audit(night, clock_events=(), end="2026-09-20T23:10:00")
    at = T0 + dt.timedelta(minutes=5)
    (night / "CLOCKSYNC.csv").write_text(
        "Phone timestamp;device;address;event;skew_sec;detail\n"
        f"{at.isoformat(timespec='milliseconds')};{H10['name']};a;resynced;0.5;watchdog\n"
    )
    tb = si.timebase(
        str(night), H10["name"], "ECG", [str(night / f"{BASE}_ECG.txt")], T0, T0 + dt.timedelta(minutes=10)
    )
    assert "unrecorded-shift-candidate" not in tb["reason"], tb["reason"]
    assert tb["status"] == "PASS", tb


def test_a_CLOCK_SET_RECORDED_AFTER_THE_STRAP_CAME_OFF_does_not_excuse_a_step(tmp_path):
    """The worn interval travels with the record set, and it has to: a clock-set written down after the
    strap came off is not evidence about the stretch being judged. The record below sits 160 s from the
    candidate — well inside `A5_RECORD_NEAR_S` — and 10 s outside the worn interval, which is the only
    geometry that separates "near the candidate" from "inside the night".

    The two bounds nearly coincide by construction: a candidate needs 120 s of after-window inside the
    scanned interval, so it can never be closer than that to the end, and 300 s of match window minus
    that leaves a narrow band for the record to land in. Here the candidate is at 23:07:30, the interval
    ends at 23:10:00 and the record is at 23:10:10."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    (night / f"{BASE}_ECG.txt").write_text(_axis(step_ms=4000.0, at_min=7.5, minutes=11))
    _seams(night)
    _runs(night, "ECG")
    _runs(night, "ACC")
    _audit(night, clock_events=(), end="2026-09-20T23:10:00")
    p = [str(night / f"{BASE}_ECG.txt")]
    end = T0 + dt.timedelta(minutes=10)

    def band(sync_at):
        (night / "CLOCKSYNC.csv").write_text(
            "Phone timestamp;device;address;event;skew_sec;detail\n"
            f"{sync_at.isoformat(timespec='milliseconds')};{H10['name']};a;resynced;0.5;watchdog\n"
        )
        return si.timebase(str(night), H10["name"], "ECG", p, T0, end)

    after = band(end + dt.timedelta(seconds=10))
    assert "unrecorded-shift-candidate" in after["reason"], after["reason"]
    inside = band(end - dt.timedelta(seconds=10))
    assert "unrecorded-shift-candidate" not in inside["reason"], (
        "the control: the SAME record 20 s earlier is inside the interval, and then it is a record"
    )


def test_a_THIN_HEAD_before_the_first_clock_set_ANNOTATES_and_the_TAIL_is_judged(tmp_path):
    """🔴 REDUCED COVERAGE ANNOTATES, A DISCONTINUITY REFUSES (owner ruling 2026-09-17, CLAUDE.md §∅).

    A recorded clock-set splits the axis, and the head before the first set is often two rows. Ranking
    that head took the whole device to UNKNOWN, which threw away 198 judgeable anchors because 2 could
    not be judged. The seam below sits 1 s in, so segment 1 holds the anchors at 0.0 s and 0.5 s and
    segment 2 holds every other one.

    The control moves the SAME seam to 60 s, where both segments carry enough anchors: then nothing is
    annotated and the key is absent. So the assertion separates the new rule from the old one rather
    than pinning a shape both would produce. Second half of residue
    `2026-10-21-the-night-judge-counts-clock-rows-that-recorded-no-clock-write`."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    (night / f"{BASE}_ECG.txt").write_text(_axis(minutes=4, step_ms=0.0))
    _runs(night, "ECG")
    _runs(night, "ACC")
    _audit(night, clock_events=(), end="2026-09-20T23:04:00")
    p = [str(night / f"{BASE}_ECG.txt")]
    end = T0 + dt.timedelta(minutes=4)

    _seam_rows(night, [(1000.0, 0.0)])
    thin = si.timebase(str(night), H10["name"], "ECG", p, T0, end)
    assert thin["status"] == "PASS", thin
    assert "segment 1/2 gave 2 anchor(s) — under 3, so it is not judged" in thin["coverage"], thin
    assert "segment 2/2" in thin["reason"], "the verdict comes from the segment that was judged"

    _seam_rows(night, [(60000.0, 0.0)])
    both = si.timebase(str(night), H10["name"], "ECG", p, T0, end)
    assert both["status"] == "PASS", both
    assert "coverage" not in both, "the control: two judgeable segments annotate nothing"


def test_EVERY_segment_THIN_keeps_the_UNKNOWN_and_writes_no_coverage_note(tmp_path):
    """⚠️ THE ANNOTATION IS NOT A LICENCE TO STOP JUDGING. When no segment carries enough anchors the
    band examined nothing, and a judge over nothing reports the absence (§∅) — so every thin segment
    ranks again and the device stays UNKNOWN with the sentence it carried before.

    A recorded set every second over a 2 Hz stream is that night: 119 seams, two anchors per segment,
    and 240 anchors in total, so the whole-file anchor floor above is cleared and the loop is reached.
    Writing this as a short file instead would have been refused one guard earlier as a DRAWN axis —
    the helper's device jitter needs about a hundred rows before any delta stops dominating."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    (night / f"{BASE}_ECG.txt").write_text(_axis(minutes=2, step_ms=0.0))
    _runs(night, "ECG")
    _runs(night, "ACC")
    _audit(night, clock_events=(), end="2026-09-20T23:02:00")
    _seam_rows(night, [(float(ms), 0.0) for ms in range(1000, 120000, 1000)])
    out = si.timebase(
        str(night), H10["name"], "ECG", [str(night / f"{BASE}_ECG.txt")], T0, T0 + dt.timedelta(minutes=2)
    )
    assert out["status"] == "UNKNOWN", out
    assert "gave 2 anchor(s) — under 3" in out["reason"], out["reason"]
    assert "coverage" not in out, "nothing was judged, so there is no reduced coverage to annotate"


def test_a_BAND_COVERAGE_note_reaches_the_DEVICE_result_and_survives_a_PASS(tmp_path):
    """🔴 `device_outcome` COLLECTS REASONS FROM FAILING AND UNDECIDED BANDS ONLY — "empty for a PASS" —
    so a band that narrowed its span and then passed had nowhere to say so. The note therefore rides on
    the device result, where `solid_night.DEVICE_EXTRAS` carries it into the verdict.

    The clean night is the one from the first test in this file, with its zero-seam sidecar replaced by
    a seam 1 s in. The band still passes; what changes is that the device now says which stretch the
    pass did not cover. The control is the clean night itself, which writes no key."""
    _good_h10(tmp_path)
    clean = _bands(tmp_path)[H10["name"]]
    assert clean["bands"]["timebase"]["status"] == "PASS", clean["bands"]["timebase"]
    assert "coverage" not in clean, "the control: no band narrowed anything"

    _seam_rows(tmp_path, [(1000.0, 0.0)])
    dev = _bands(tmp_path)[H10["name"]]
    assert dev["bands"]["timebase"]["status"] == "PASS", dev["bands"]["timebase"]
    assert list(dev["coverage"]) == ["timebase"], dev["coverage"]
    # ONE anchor, not two: this helper writes one host arrival per batch rather than one per row, so the
    # first second of the stream contributes a single point. The head is thinner here than in the test
    # above, which is the shape the box actually produces.
    assert "segment 1/2 gave 1 anchor(s) — under 3, so it is not judged" in dev["coverage"]["timebase"]


def test_the_ANCHOR_FLOOR_is_a_FLOOR_so_a_tail_of_EXACTLY_THREE_is_judgeable(tmp_path):
    """Kills `any(len(seg) >= TB_MIN_ANCHORS …)` -> `>`. The floor admits a segment that sits ON it, so
    a tail of exactly three anchors is enough to judge and the thin head beside it annotates. Under `>`
    no segment counts as judgeable, both segments rank again, and the head takes the device to UNKNOWN
    with no note — the behaviour this rule replaced.

    Constructed, not searched: five anchors with a recorded set 1 s in, so the head holds two and the
    tail holds three. The device deltas take three distinct values over four steps (modal share 0.5),
    which keeps the drawn branch from refusing the file before the segments are ever cut."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    _pairs(night, [(0, 0), (500, 520_000_000), (1000, 1_010_000_000), (1500, 1_470_000_000), (2000, 1_990_000_000)])
    _seam_rows(night, [(1000.0, 0.0)])
    _runs(night, "ECG")
    _runs(night, "ACC")
    _audit(night, clock_events=(), end="2026-09-20T23:00:03")
    out = si.timebase(
        str(night), H10["name"], "ECG", [str(night / f"{BASE}_ECG.txt")], T0, T0 + dt.timedelta(seconds=3)
    )
    assert "coverage" in out, out
    assert "segment 1/2 gave 2 anchor(s) — under 3" in out["coverage"], out["coverage"]
    assert "segment 2/2" in out["reason"], out["reason"]


def test_a_FAILING_segment_OUTRANKS_an_undecided_one_that_came_FIRST(tmp_path):
    """Kills `rank = {"FAIL": 2, "UNKNOWN": 1, "PASS": 0}` -> `{"FAIL": 2, "UNKNOWN": 2, …}`. The
    aggregation keeps a segment only when its rank is STRICTLY greater, so equal ranks leave the first
    segment standing. With UNKNOWN tied to FAIL an undecided head therefore hides a failing tail, and
    the device reads "could not be decided" over a stretch that was decided and failed.

    The order is what makes the mutant visible, and it has to be this one: a FAIL arriving first keeps
    FAIL under either table. Segment 1 is five anchors whose residual never moves, which is the inert
    branch — the host column adds nothing, so there is no second clock to judge. Segment 2 is the
    refusal-bound construction from `test_a_rate_exactly_at_the_refusal_bound_is_REFUSED`, 22 anchors
    with the residual falling 1050 ms per second, which is -50000 ppm to the bit. Neither segment is
    thin, so the night also controls the annotation: nothing narrowed, and no note is written."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    pairs = []
    for i in range(5):
        h = 1000 * i + (i % 3) * 7 + (i % 7) * 11
        pairs.append((h, h * 1_000_000))
    for i in range(5, 27):
        h = 1000 * i + (i % 3) * 7 + (i % 7) * 11
        pairs.append((h, (h + 1050 * (i - 5)) * 1_000_000))
    _pairs(night, pairs)
    _seam_rows(night, [(5000.0, 0.0)])
    _runs(night, "ECG")
    _runs(night, "ACC")
    _audit(night, clock_events=(), end="2026-09-20T23:00:30")
    out = si.timebase(
        str(night), H10["name"], "ECG", [str(night / f"{BASE}_ECG.txt")], T0, T0 + dt.timedelta(seconds=30)
    )
    assert out["status"] == "FAIL", out
    assert "segment 2/2" in out["reason"] and "ppm" in out["reason"], out["reason"]
    assert "coverage" not in out, "both segments are judgeable, so nothing is annotated"


def test_the_SPAN_in_the_timebase_reason_is_MINUTES(tmp_path):
    """`span_s / 60` — and a 61-minute axis is the plant that can tell 60 from anything near it, because
    the reason rounds to whole minutes and 3,660 s over 61 reads as exactly 60."""
    (tmp_path / f"{BASE}_ECG.txt").write_text(_axis(minutes=61, step_ms=0.0))
    _seams(tmp_path)
    _runs(tmp_path, "ECG")
    _runs(tmp_path, "ACC")
    # No `clock_events` key at all: the record set is unreadable, which is the branch that renders the
    # span. The night is UNKNOWN for that reason and the axis measurement is still stated.
    _audit(tmp_path, end="2026-09-21T00:01:00")
    (tmp_path / "LOSS-AUDIT.json").write_text(
        json.dumps({"journal": "read", "devices": {H10["name"]: {"file": f"{BASE}_ECG.txt", "gaps": []}}})
    )
    tb = si.timebase(
        str(tmp_path), H10["name"], "ECG", [str(tmp_path / f"{BASE}_ECG.txt")], T0, T0 + dt.timedelta(minutes=61)
    )
    assert tb["status"] == "UNKNOWN", tb
    assert "over 61 min" in tb["reason"], tb["reason"]
    assert "the A5 record set could not be read" in tb["reason"]


def test_GUARD_2_reads_THE_AFTER_WINDOW_and_its_neighbourhood_and_nothing_else(tmp_path):
    """Guard 2's question is whether the level AFTER the candidate was measured on data that exists and
    is flowing normally, so the stretch it looks at is the after-window `[at+60 s, at+120 s)` plus
    `A5_GAP_NEAR_S` past its far edge — and nothing before it. A gap in the 60 s between the candidate
    and the window is not in that stretch: the level after is still measured on flowing data.

    Both arms of the overlap are needed and each needs its own plant. `g1 > a0` asks whether the gap
    reaches INTO the window and `g0 < a1 + near` whether it starts before the neighbourhood ends; an
    `or` between them makes any gap anywhere fire, and either edge slipping by a millisecond changes
    which nights are refused."""
    at = A5_T0_MS + 200_000.0
    a0, a1 = at + si.A5_AFTER_MS[0], at + si.A5_AFTER_MS[1]

    def band(*gaps):
        return si.unrecorded_shift(_scan([(0.0, 0.0), (200.0, 4000.0)], gaps=gaps), [], 2.0)["reason"]

    fires = "persistence across a gap"
    assert fires in band((a0 + 1_000.0, a0 + 3_000.0)), "a gap INSIDE the window — the plain case"
    assert fires not in band((at + 1_000.0, a0 - 1_000.0)), "between the candidate and the window: not read"
    assert fires not in band((A5_T0_MS + 1_000.0, A5_T0_MS + 3_000.0)), "long before the candidate: not read"
    # The two edges, at the millisecond.
    assert fires not in band((a0 - 2_000.0, a0)), "a gap ENDING exactly at the window's start is before it"
    assert fires in band((a0 - 2_000.0, a0 + 1.0)), "one millisecond into the window IS into the window"
    near_end = a1 + si.A5_GAP_NEAR_MS
    assert fires not in band((near_end, near_end + 2_000.0)), "a gap starting at the end of the neighbourhood"
    assert fires in band((near_end - 1.0, near_end + 2_000.0)), "one millisecond earlier is inside it"


def test_a_RECORD_at_EXACTLY_the_MATCH_DISTANCE_makes_the_step_RECORDED(tmp_path):
    """`A5_RECORD_NEAR_S` is pre-stated at 300 s — "over four times" the 68 s lag the 2026-08-18 journal
    actually showed — and the bound is INCLUSIVE. A record at exactly 300 s is a record; convicting the
    step it belongs to is the mistake the constant exists to prevent."""
    at = A5_T0_MS + 200_000.0
    scan = _scan([(0.0, 0.0), (200.0, 4000.0)])
    assert si.unrecorded_shift(scan, [at + si.A5_RECORD_NEAR_MS], 2.0) is None, "exactly 300 s after"
    assert si.unrecorded_shift(scan, [at - si.A5_RECORD_NEAR_MS], 2.0) is None, "and exactly 300 s before"
    out = si.unrecorded_shift(scan, [at + si.A5_RECORD_NEAR_MS + 1.0], 2.0)
    assert out is not None and "unrecorded-shift-candidate" in out["reason"], "one millisecond further is not"


def test_the_DENSITY_SPAN_is_CLOSED_at_both_of_the_persistence_windows_far_edges(tmp_path):
    """`clock-sets too dense to attribute` counts the records inside one candidate's PERSISTENCE SPAN —
    from the before-window's far edge to the after-window's — and the span is closed at both. Two
    records sitting exactly on the two edges are the storm's minimum case: ±15–30 s flips minutes apart
    that cannot be assigned to one another, which is neither recorded nor unrecorded."""
    at = A5_T0_MS + 200_000.0
    scan = _scan([(0.0, 0.0), (200.0, 4000.0)])
    edges = [at + si.A5_BEFORE_MS[0], at + si.A5_AFTER_MS[1]]
    out = si.unrecorded_shift(scan, edges, 2.0)
    assert out is not None and "clock-sets too dense to attribute" in out["reason"], out
    assert f"{si.A5_DENSE_RECORDS} clock events (2 records) around" in out["reason"], out["reason"]
    # A millisecond outside either edge and the pair is no longer inside one span — the earlier record
    # then simply makes the step RECORDED, which is the softer answer and the right one.
    assert si.unrecorded_shift(scan, [edges[0] - 1.0, edges[1]], 2.0) is None
    assert si.unrecorded_shift(scan, [edges[0], edges[1] + 1.0], 2.0) is None


# ── §3.1b the DENSITY arm counts EVENTS, and ONE EVENT IS RECORDED BY THREE SOURCES AT ONCE ─────────
#
# The 2026-11-01 night read UNKNOWN over a step every source recorded. One sync writes a journal line, a
# `CLOCKSYNC.csv` row AND — at the PMD restart it forces — a seam, so counting ROWS counted one event
# three times and `A5_DENSE_RECORDS = 2` was passed by a single clock-set. Measured on that night: the
# three records span 25 s, against the storm's ~5.5 min between flips that genuinely cannot be assigned
# to one another. `A5_EVENT_CLUSTER_S` sits 5x above the one and 5x below the other, pre-stated.


def test_MAGNITUDE_AGREEMENT_is_RELATIVE_to_the_larger_and_lets_ABSENCE_AGREE():
    """ABSENCE AGREES HERE, which is §∅ read the other way round, and the docstring says why: a journal
    clock-event line names no number the night persisted, so it cannot contradict a magnitude — and
    treating absence as disagreement would let the journal's own line split the event it records.

    The signs are not compared. A seam's step is the device clock moving onto host time and the CSV's
    skew is how far behind it was, so one event is recorded with opposite signs by the two sources."""
    assert si._mags_agree(None, None) is True
    assert si._mags_agree(None, 15.0) is True
    assert si._mags_agree(15.0, None) is True
    assert si._mags_agree(-246245660.72, 247288549.0) is True, (
        "the two measured firmware-default reads, 0.4 % apart with opposite signs — one skew"
    )
    assert si._mags_agree(15.0, -30.0) is False, "the storm's flips, 100 % apart — two skews"
    assert si._mags_agree(0.0, 0.0) is True, "two zeros agree; the relative test cannot divide by the larger"
    assert si._mags_agree(0.0, 15.0) is False, "but a zero and a number do not"
    assert si._mags_agree(1.0, 0.5) is False, (
        "and ONLY a larger of zero skips the relative test — a pair whose larger is 1.0 is an ordinary "
        "pair, which is the mutation the gate found (`x__mags_agree__mutmut_14`)"
    )
    assert si._mags_agree(100.0, 100.0 * (1.0 - si.A5_SKEW_AGREE_FRAC)) is True, "at the bound, inside it"
    assert si._mags_agree(100.0, 98.9) is False


def test_CLOCK_EVENTS_CLUSTER_IN_TIME_and_a_DISAGREEING_MAGNITUDE_SPLITS_THEM():
    """The 2026-11-01 shape against the storm's, as the clustering sees them."""
    t0 = A5_T0_MS
    assert si._clock_event_clusters([]) == [], "§∅ — no records is no events, not one empty event"
    three = [t0, t0 + 1000.0, t0 + 25_000.0]
    assert si._clock_event_clusters(three, {t0: -247288549.0, t0 + 25_000.0: 247288549.0}) == [three], (
        "a journal line, a CSV row and the seam the restart forces — one sync, one event"
    )
    assert si._clock_event_clusters([t0, t0 + 330_000.0], {}) == [[t0], [t0 + 330_000.0]], (
        "the measured storm: 5.5 min apart is two events whatever they name"
    )
    assert si._clock_event_clusters([t0, t0 + 1000.0], {t0: 15.0, t0 + 1000.0: -30.0}) == [[t0], [t0 + 1000.0]], (
        "and two records a second apart that name DIFFERENT skews are two events, however close in time"
    )
    assert si._clock_event_clusters([t0 + 1000.0, t0]) == [[t0, t0 + 1000.0]], "the input is sorted first"


def test_the_CLUSTER_BOUND_is_CLOSED_at_A5_EVENT_CLUSTER_S():
    """A pre-stated bound, so the comparison that reads it is asserted at the bound and one ms past it."""
    t0, bound = A5_T0_MS, si.A5_EVENT_CLUSTER_MS
    assert si._clock_event_clusters([t0, t0 + bound]) == [[t0, t0 + bound]], "at the bound, one event"
    assert si._clock_event_clusters([t0, t0 + bound + 1.0]) == [[t0], [t0 + bound + 1.0]], "a ms past it, two"


def test_an_UNNAMED_record_CARRIES_the_NEXT_magnitude_so_the_cluster_keeps_its_claim():
    """The journal's record comes first and names nothing. If the cluster kept `None` as its magnitude,
    every later record would agree with it by the absence rule and a real storm inside one minute would
    collapse. The first NAMED magnitude is carried forward instead, and it is what the third record is
    tested against."""
    t0 = A5_T0_MS
    out = si._clock_event_clusters([t0, t0 + 1000.0, t0 + 2000.0], {t0 + 1000.0: 15.0, t0 + 2000.0: -30.0})
    assert out == [[t0, t0 + 1000.0], [t0 + 2000.0]], out


def test_ONE_RECORDED_CLOCK_EVENT_CONCEDES_THE_HEAD_and_lets_the_SEGMENT_AFTER_decide(tmp_path):
    """The 2026-11-01 verdict, which `A5_DENSE_RECORDS` got wrong. Three records collapse to one event,
    so the step is RECORDED — and §∅'s owner ruling of 2026-09-17 then governs what to do with it: the
    discontinuity itself is refused by the segment split, and what is left is ONE segment carrying a
    head with no usable absolute time, which is reduced COVERAGE and annotates.

    The reason and the coverage are asserted WHOLE. Both carry a count and a divisor, and a fragment
    match would leave every mutation of the rest alive."""
    at = A5_T0_MS + 200_000.0
    scan = _scan([(0.0, 0.0), (200.0, 4000.0)])
    recs = [at, at + 1000.0, at + 25_000.0]
    out = si.unrecorded_shift(scan, recs, 2.0, {at: -247288549.0, at + 25_000.0: 247288549.0})
    assert out is not None and out["status"] == "PASS", out
    assert out["reason"] == (
        f"one recorded clock event at +4 s persistent shift at {_at(200.0)} — 3 records inside the window "
        "collapse to one, so the segment after the set decides"
    )
    assert out["coverage"] == "200 s before the recorded clock-set carry no usable absolute time"


def test_the_CONCEDED_HEAD_REACHES_THE_NIGHTS_OWN_COVERAGE_CHANNEL(tmp_path):
    """A concession nobody can read is not a concession. `timebase` carries `coverage` into the band's
    notes channel, where the thin-segment annotation already lives, so one reader meets both.

    This is the 2026-11-01 shape at BAND level: a seam and a `CLOCKSYNC.csv` row at one instant naming
    one magnitude. Two records inside the window used to read as two clock-sets, and the whole device
    returned UNKNOWN over a step the night had recorded twice."""
    d = tmp_path / "2026-09-20"
    d.mkdir()
    (d / "CLOCKSYNC.csv").write_text(
        "Phone timestamp;device;address;event;skew_sec;detail\n"
        f"2026-09-20T23:12:00;{H10['name']};a;resynced;244000.0;watchdog\n"
    )
    tb = _stepped(d, step_ms=2.44e8 * 1000.0)
    assert tb["status"] == "PASS", tb["reason"]
    assert (
        "one recorded clock event at -2.44e+08 s persistent shift at 23:12:00 — 2 records inside the "
        "window collapse to one, so the segment after the set decides"
    ) in tb["reason"], tb["reason"]
    assert "720 s before the recorded clock-set carry no usable absolute time" in tb["coverage"], tb["coverage"]


def test_TWO_DISAGREEING_MAGNITUDES_REACH_THE_BAND_AS_TWO_EVENTS(tmp_path):
    """The band level of the test above, with the two sources naming skews that cannot be one event: the
    seam records a 2.44e+08 s step and the CSV row a second later records 15 s, which is 100 % apart.

    Nothing may collapse them. The magnitudes travel from the night's own files to the clustering
    through ONE argument, and the mutation gate dropped it three ways at this call site — the map
    itself, the device whose rows carry the CSV half, and the argument (`x_timebase__mutmut_257`,
    `__mutmut_261`, `__mutmut_264`). Each of the three reads as ONE event and concedes a recorded
    clock-set over a step no single record can account for."""
    d = tmp_path / "2026-09-20"
    d.mkdir()
    (d / "CLOCKSYNC.csv").write_text(
        "Phone timestamp;device;address;event;skew_sec;detail\n"
        f"2026-09-20T23:12:01;{H10['name']};a;resynced;15.0;watchdog\n"
    )
    tb = _stepped(d, step_ms=2.44e8 * 1000.0)
    assert tb["status"] == "UNKNOWN", tb["reason"]
    assert "clock-sets too dense to attribute — 2 clock events (2 records) around" in tb["reason"], tb["reason"]


def test_THE_MAGNITUDES_ARE_WHAT_THE_TRIPWIRE_SPLITS_THE_SPAN_ON():
    """The same two records, read twice: with the magnitudes they name, and without them.

    Two rows a second apart naming skews 100 % apart are TWO events the density arm cannot attribute,
    and the identical rows with no magnitude in hand are ONE event the night recorded. The argument is
    the only difference between the two calls, so it is what carries the decision — which is what the
    mutation gate asked when it dropped it (`x_unrecorded_shift__mutmut_143`, `__mutmut_145`)."""
    at = A5_T0_MS + 200_000.0
    scan = _scan([(0.0, 0.0), (200.0, 4000.0)])
    recs = [at, at + 1000.0]
    out = si.unrecorded_shift(scan, recs, 2.0, {at: 15.0, at + 1000.0: -30.0})
    assert out is not None and out["status"] == "UNKNOWN", out
    assert out["reason"] == (
        f"clock-sets too dense to attribute — 2 clock events (2 records) around +4 s persistent shift at {_at(200.0)}"
    ), out["reason"]
    without = si.unrecorded_shift(scan, recs, 2.0, None)
    assert without is not None and without["status"] == "PASS", without
    assert "one recorded clock event" in without["reason"], without["reason"]


def test_NO_ANCHORS_IS_NO_CANDIDATE_and_the_FLOOR_BELONGS_TO_THE_GRID():
    """The only count this function guards is ZERO, and the grid holds the rest.

    A vantage needs 90 s of segment behind it and 120 s ahead, and a segment's anchors sit at most
    `A5_REANCHOR_S` apart — so n anchors span at most 60(n-1) s and five is the fewest that can reach
    210 s. Three cannot, whatever a floor here says, which is why the `TB_MIN_ANCHORS` restatement this
    carried was indistinguishable from a relaxed one (`x_unrecorded_shift__mutmut_6`). `timebase` states
    the contract's floor in its own words, where a reader meets it."""
    assert si.unrecorded_shift({"anchors": []}, [], 2.0) is None
    three = _scan([(0.0, 0.0)], spacing_ms=si.A5_REANCHOR_MS, span_s=120.0)
    assert len(three["anchors"]) == 3, three["anchors"]
    assert si.unrecorded_shift(three, [], 2.0) is None


def test_a_REANCHOR_of_EXACTLY_A5_REANCHOR_S_does_not_split_the_axis(tmp_path):
    """`A5_REANCHOR_S` is the capture's own seam bound, and the split is strict: a 60.000 s re-anchor is
    the widest one that leaves the anchors on ONE axis. The count is where it shows — a split that
    should not have happened loses the vantages that straddle it."""
    base = _scan([(0.0, 0.0), (200.0, 4000.0)], spacing_ms=si.A5_BIN_MS, span_s=400.0)
    whole = si.unrecorded_shift(base, [], 2.0)
    assert whole["vantages"] == 20

    def with_reanchor(gap_ms):
        a = list(base["anchors"])
        tail = [(t + gap_ms - si.A5_BIN_MS, d + gap_ms - si.A5_BIN_MS) for t, d in a[20:]]
        return si.unrecorded_shift(dict(base, anchors=a[:20] + tail, last_row_ms=tail[-1][0] + 200_000), [], 2.0)

    at_bound = with_reanchor(si.A5_REANCHOR_MS)
    assert at_bound["vantages"] == 20, "exactly 60 s is still one axis, so every vantage survives"
    # A millisecond more IS a split, and here it costs the candidate entirely: the two halves span 200 s
    # each, under the 210 s a vantage needs, so neither can host one. That is the right answer for a
    # split axis — two clocks are not one stretch of signal — and it is the sharpest possible evidence
    # that the comparison is strict.
    assert with_reanchor(si.A5_REANCHOR_MS + 1.0) is None


def test_the_BEFORE_WINDOW_ENDS_BEFORE_THE_VANTAGE_and_never_reaches_past_it(tmp_path):
    """The before-window is `[vantage − 90 s, vantage − 30 s)`: it ends BEFORE the vantage, so the level
    it reports is a level that existed before the candidate. A window reaching 30 s PAST the vantage
    instead would mix data from after the candidate into the level "before" it, which is not before by
    any reading — and the magnitude it then reports is the difference between two overlapping windows.

    A LATENCY TRANSIENT FOLLOWED BY A STEP is what separates the two, and it is the corpus's commonest
    shape: 1,237 of 1,756 events above 1 s were transients that RETURN. A single step cannot separate
    them at all (measured: 1,224 single-step plants, 0 distinguishing), because the strongest vantage's
    before-window is clear of the step either way. Here the residual dips to −3 s at 20 s, returns at
    65 s, and the real step lands at 95 s."""
    out = si.unrecorded_shift(_scan([(0.0, 0.0), (20.0, -3000.0), (65.0, 0.0), (95.0, 4000.0)]), [], 2.0)
    assert out is not None
    assert out["reason"] == (
        f"unrecorded-shift-candidate — +7 s persistent shift at {_at(95.0)}, with no record in any of the three sources"
    ), "the instant is the step; the magnitude is from the level the window actually measured"


# ── §3.2 `score_devices` — the band assembly, which is a set of ARGUMENT FORWARDINGS ────────────────
#
# This function decides almost nothing itself; what it does is hand each band the night, the DEVICE and
# the model. A forwarding is invisible in a verdict unless the test gives the argument something to
# matter FOR — which is exactly how a basename reached `clock_records` where a device name belonged, and
# why `test_a_step_the_CLOCKSYNC_SIDECAR_recorded_reaches_the_BAND_and_excuses_it` could not see it: that
# test calls `timebase` directly, so the CALL SITE went unobserved.


def test_score_devices_FORWARDS_the_device_NAME_to_the_bands_that_key_on_it(tmp_path):
    """Two devices, and the night's evidence names only ONE of them. `completeness` looks the declared
    rate up per device and `timebase` hands the device on to the record set, so a name that does not
    arrive makes both bands answer about a device that is not there."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    (night / f"{BASE}_ECG.txt").write_text(_axis(step_ms=4000.0))
    _seams(night)
    _runs(night, "ECG")
    _runs(night, "ACC")
    _audit(night, clock_events=(), end="2026-09-20T23:10:00")
    at = T0 + dt.timedelta(minutes=5)
    (night / "CLOCKSYNC.csv").write_text(
        "Phone timestamp;device;address;event;skew_sec;detail\n"
        f"{at.isoformat(timespec='milliseconds')};{H10['name']};a;resynced;0.5;watchdog\n"
    )
    tb = _bands(night)[H10["name"]]["bands"]["timebase"]
    assert "unrecorded-shift-candidate" not in tb["reason"], tb["reason"]
    # The control that makes it a forwarding test: the SAME night with the record written against a
    # DIFFERENT device name is not this device's record, so the tripwire fires.
    (night / "CLOCKSYNC.csv").write_text(
        "Phone timestamp;device;address;event;skew_sec;detail\n"
        f"{at.isoformat(timespec='milliseconds')};Polar VeritySense 1234;a;resynced;0.5;watchdog\n"
    )
    other = _bands(night)[H10["name"]]["bands"]["timebase"]
    assert "unrecorded-shift-candidate" in other["reason"], other["reason"]


def test_score_devices_FORWARDS_the_MODEL_and_the_NIGHT_to_every_band(tmp_path):
    """The model selects the stream map and the night selects the files. A device whose model does not
    reach the bands is scored against the wrong stream set; a night that does not reach
    `expected_devices` makes an OPTIONAL device's "did it capture?" test read the wrong directory."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    (night / f"{BASE}_ECG.txt").write_text(_axis())
    _seams(night)
    _runs(night, "ECG")
    _runs(night, "ACC")
    _audit(night, clock_events=())
    got = _bands(night)[H10["name"]]["bands"]
    assert got["validity"]["status"] == "PASS", got["validity"]
    assert got["clocks"]["status"] == "PASS", got["clocks"]
    # An OPTIONAL device is included only on a night that holds its files — which needs the NIGHT.
    ring = {"name": "Wellue O2Ring-S", "model": "O2Ring-S", "optional": True}
    assert si.expected_devices(str(night), [H10, ring]) == [H10], "the ring captured nothing this night"
    assert si.expected_devices(str(night), [ring]) == [], "and it is not expected on its own"


def test_score_devices_names_a_device_by_its_MODEL_when_it_carries_no_NAME(tmp_path):
    """`d.get("name") or d.get("model")` — the fallback is the model, and it has to be a real key: a
    device keyed under `"None"` would be a device the audit can never match and the verdict can never
    attribute."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    got = si.score_devices(str(night), [{"model": "H10"}])
    assert list(got) == ["H10"], got
    assert "None" not in got


def test_score_devices_KEEPS_GOING_after_a_device_it_cannot_score(tmp_path):
    """`continue`, not `break`: an unscorable device is skipped and the NEXT one is still scored. The
    fixture puts the scorable device AFTER both skipped ones, because that is the only arrangement in
    which the loop's skip semantics are observable at all — a `break` on either skip would silently drop
    every device behind it, and a night would be judged on a subset nobody chose."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    (night / f"{BASE}_ECG.txt").write_text(_axis())
    _seams(night)
    _runs(night, "ECG")
    _runs(night, "ACC")
    _audit(night, clock_events=())
    unknown_model = {"name": "Mystery Strap", "model": "NotAModel"}  # hits the `model not in MODELS` skip
    no_files = {"name": "Wellue O2Ring-S", "model": "O2Ring-S"}  # hits the `not primaries` skip
    got = si.score_devices(str(night), [unknown_model, no_files, H10])
    assert list(got) == ["Mystery Strap", "Wellue O2Ring-S", H10["name"]], list(got)
    assert "no stream map" in got["Mystery Strap"]["bands"]["presence"]["reason"]
    assert "indistinguishable" in got["Wellue O2Ring-S"]["bands"]["presence"]["reason"]
    assert got[H10["name"]]["bands"]["validity"]["status"] == "PASS", "the device BEHIND the skips is scored"


def test_an_ABSENT_AUDIT_leaves_both_bands_UNKNOWN_and_says_which_term_is_missing(tmp_path):
    """§∅: with no `LOSS-AUDIT.json` there is no worn interval, so continuity and completeness are
    UNKNOWN — and each carries its own named reason rather than a bare status. The status word and the
    reason are separate claims and a decision needs both."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    (night / f"{BASE}_ECG.txt").write_text(_axis())
    _seams(night)
    _runs(night, "ECG")
    _runs(night, "ACC")
    bands = _bands(night)[H10["name"]]["bands"]
    assert bands["continuity"]["status"] == "UNKNOWN"
    assert bands["continuity"]["reason"] == f"{si.LOSS_AUDIT_NAME} absent or unreadable"
    assert bands["completeness"]["status"] == "UNKNOWN"
    assert bands["completeness"]["reason"].startswith("no worn interval: "), bands["completeness"]
    assert len(bands["completeness"]["reason"]) > len("no worn interval: "), "the reason names the term"


def test_score_devices_FORWARDS_the_NAME_to_COMPLETENESS_through_the_PMDNEG_ROW(tmp_path):
    """The forwarding that only a night WITHOUT a seam sidecar can observe. `negotiated_rate` reads the
    sidecar beside the stream first, and that is keyed by the FILE — so while one exists the device name
    is never consulted and a dropped name changes nothing. With the sidecar's rate absent the lookup
    falls back to `PMDNEG.csv`, whose rows are keyed by DEVICE, and the name becomes load-bearing: no
    name, no rate, and the completeness band stops binding at all.

    This is the same measurement #3243 recorded for `completeness` directly. Here it is the CALL SITE."""
    _ecg(tmp_path, seconds=200, rate=2.0)
    _seams(tmp_path, rate=None)  # a sidecar with NO negotiated rate, so the device lookup is reached
    _runs(tmp_path, "ECG")
    _runs(tmp_path, "ACC")
    _audit(tmp_path)
    (tmp_path / "PMDNEG.csv").write_text(
        "Phone timestamp;device;address;stream;requested_hz;offered_hz;chosen_hz;ack;how\n"
        f"t;{H10['name']};a;ecg;;130;2;ok;negotiated\n"
    )
    bound = _bands(tmp_path)[H10["name"]]["bands"]["completeness"]
    assert bound["status"] in ("PASS", "FAIL"), f"the band BINDS when the rate is found: {bound}"
    # The control: the same row written against another device is not this device's rate.
    (tmp_path / "PMDNEG.csv").write_text(
        "Phone timestamp;device;address;stream;requested_hz;offered_hz;chosen_hz;ack;how\n"
        "t;Polar VeritySense 1234;a;ecg;;130;2;ok;negotiated\n"
    )
    unbound = _bands(tmp_path)[H10["name"]]["bands"]["completeness"]
    assert unbound["status"] == "UNKNOWN", f"no rate for THIS device, so no denominator: {unbound}"


def test_score_devices_FORWARDS_the_NIGHT_to_the_OPTIONAL_device_test(tmp_path):
    """§3.2: an `optional` device is expected only on a night that holds its files, and "this night" is
    the argument. A night that does not reach `expected_devices` makes that test read the wrong
    directory — and then an optional backup is either scored on a night it never captured or dropped
    from one it did."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    _ecg(night)
    _seams(night)
    _runs(night, "ECG")
    _runs(night, "ACC")
    _audit(night)
    ring = {"name": "Wellue O2Ring-S", "model": "O2Ring-S", "optional": True}
    assert list(si.score_devices(str(night), [H10, ring])) == [H10["name"]], "the ring captured nothing"
    # Now give the ring a file IN THIS NIGHT: it becomes expected, and is scored.
    (night / "Wellue_O2Ring-S_S8AW2100_20260920230000_SPO2.csv").write_text("Time;Oxygen Level\n")
    got = si.score_devices(str(night), [H10, ring])
    assert list(got) == [H10["name"], ring["name"]], list(got)


def test_an_AUDIT_WITH_NO_ENTRY_for_the_device_leaves_both_bands_UNKNOWN(tmp_path):
    """The other no-worn-interval path, and it is a DIFFERENT branch from an absent audit: the file is
    there and readable, and it simply does not mention this device. Continuity and completeness are both
    UNKNOWN and both name the term that is missing — a status without its reason is half a decision, and
    §∅ wants the absence NAMED rather than scored.

    Separate from `test_an_ABSENT_AUDIT_leaves_both_bands_UNKNOWN_and_says_which_term_is_missing`
    because the two arms are written out twice in `score_devices`, so a test of one leaves the other's
    status unobserved — measured: the second arm's status word survived mutation with the first covered."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    _ecg(night)
    _seams(night)
    _runs(night, "ECG")
    _runs(night, "ACC")
    # An audit that names ANOTHER device: readable, present, and silent about this one.
    (night / "LOSS-AUDIT.json").write_text(
        json.dumps({"journal": "read", "clock_events": [], "devices": {"Polar VeritySense 1234": {"gaps": []}}})
    )
    bands = _bands(night)[H10["name"]]["bands"]
    for term in ("continuity", "completeness"):
        assert bands[term]["status"] == "UNKNOWN", f"{term}: {bands[term]}"
        assert bands[term]["reason"] == f"no worn interval: {si.LOSS_AUDIT_NAME} has no entry for this device", (
            f"{term}: {bands[term]['reason']}"
        )


# ── E18 · the CLOCK stream is a separate spec field from the completeness PRIMARY ───────────────────


def test_the_RING_s_TIMEBASE_is_NOT_APPLICABLE_because_it_STAMPS_NO_WAVEFORM(tmp_path):
    """🔴 THE 2026-10-04 NIGHT. First night with LOSS, H10 and Verity all PASS, and the ring alone
    UNKNOWN — "`…_SPO2.csv` carries no `sensor timestamp [ns]` column — no device clock". True of that
    file and not a finding about the night: the timebase band was reading the COMPLETENESS PRIMARY, and
    for the ring that is a polled vitals CSV whose stamps the host draws.

    The ring's answer is NOT_APPLICABLE and the reason is about the EXPORTED AXIS, never the hardware.
    The ring HAS a crystal and we discipline it (`oxyii.SET_UTC_TIME`); `O2RING-PROTOCOL-2026-07-17`
    §153 says that RTC "must never stamp the waveform", and every optical stream's `sensor timestamp
    [ns]` is the HOST's — `accraw`/`ppg2w`/`pletha` write a literal 0, and `_PPG.txt`'s column is
    `O2PpgGrid`, "the host lays its samples on a grid and writes that grid". Judging that grid as a
    device axis could PASS it, which is worse than refusing."""
    _spo2(tmp_path, rows=200)
    _audit(tmp_path, file=f"{RING_BASE}_SPO2.csv")
    tb = _bands(tmp_path, devices=(RING,))[RING["name"]]["bands"]["timebase"]
    assert tb["status"] == "NOT_APPLICABLE", tb
    assert tb["reason"] == si.NO_DEVICE_AXIS, tb["reason"]
    assert "no device clock" not in tb["reason"], "the old wording was about the FILE, not the device"


def test_a_RING_PPG_FILE_does_not_change_the_bands_answer(tmp_path):
    """The control for the premise this unit started from. A `_PPG.txt` sitting beside the ring's SPO2 —
    with the host's grid in its `sensor timestamp [ns]` column, exactly as the box writes it — must NOT
    make the band start measuring: the ring's spec names no clock stream, so the file's presence is
    irrelevant and the answer is the same NOT_APPLICABLE."""
    _spo2(tmp_path, rows=200)
    (tmp_path / f"{RING_BASE}_PPG.txt").write_text(
        "# timebase=host\nPhone timestamp;sensor timestamp [ns];channel 0\n"
        + "\n".join(f"2026-09-20T23:00:{i:02d}.000;{i * 7953045};{500 + i}" for i in range(40))
        + "\n"
    )
    _audit(tmp_path, file=f"{RING_BASE}_SPO2.csv")
    tb = _bands(tmp_path, devices=(RING,))[RING["name"]]["bands"]["timebase"]
    assert tb["status"] == "NOT_APPLICABLE", tb
    assert tb["reason"] == si.NO_DEVICE_AXIS


def test_the_RING_s_COMPLETENESS_still_reads_the_SPO2_PRIMARY(tmp_path):
    """The other half of the separation: moving the timebase band off the primary must not move the
    completeness band onto something else. `primary` is still SPO2 and the polled-stream rule still
    applies to it (#3243), so the band does not bind and says why."""
    _spo2(tmp_path, rows=200)
    _audit(tmp_path, file=f"{RING_BASE}_SPO2.csv")
    # `completeness` called directly, as the other ring tests do: `_audit` keys its one device entry by
    # the H10's name, so routing the ring through `_bands` gives it no worn interval and the band answers
    # about THAT instead — a fixture artefact, not the property under test.
    comp = si.completeness(
        str(tmp_path),
        RING["name"],
        "O2Ring-S",
        [str(tmp_path / f"{RING_BASE}_SPO2.csv")],
        T0,
        T0 + dt.timedelta(seconds=200),
    )
    assert comp["status"] == "NOT_APPLICABLE", comp
    assert "polled stream" in comp["reason"], comp["reason"]
    assert si.MODELS["O2Ring-S"]["primary"] == "SPO2", "and the band read the primary, which is unchanged"


def test_a_DECLARED_CLOCK_STREAM_THAT_IS_MISSING_this_night_is_UNKNOWN_not_inapplicable(tmp_path):
    """§∅, and the distinction the two answers carry. A model whose spec names NO clock stream is
    NOT_APPLICABLE — examined, and the rule does not bind. A model whose spec DOES name one, on a night
    that holds no such file, is UNKNOWN — the rule binds and the input is absent. Collapsing the two
    would publish "not applicable" about a strap whose clock we simply failed to record."""
    tb = si.timebase(str(tmp_path), H10["name"], "ECG", [], T0, T0 + dt.timedelta(hours=1))
    assert tb["status"] == "UNKNOWN", tb
    assert tb["reason"] == "no `ECG` stream this night, so no device axis could be read", tb["reason"]


def test_the_CLOCK_TAG_per_model_is_the_stream_that_reports_a_DEVICE_time(tmp_path):
    """Stated once, here, rather than re-derived per band: the Polars report a per-sample device time on
    the stream they are judged on, and the ring reports none on any stream."""
    assert si.MODELS["H10"]["clock"] == "ECG"
    assert si.MODELS["VeritySense"]["clock"] == "PPG"
    assert si.MODELS["O2Ring-S"]["clock"] is None
    # …and `clock` is not `primary`: the ring is the device where they differ, which is the whole unit.
    assert si.MODELS["O2Ring-S"]["primary"] == "SPO2"
    assert all(m["clock"] == m["primary"] for k, m in si.MODELS.items() if m["clock"] is not None)


def test_the_POLAR_BANDS_are_UNCHANGED_by_the_clock_spec_split(tmp_path):
    """🔴 THE CONTROL FOR THE WHOLE UNIT. Both Polars' `clock` EQUALS their `primary`, so the band must
    open the same file and reach the same verdict — and the assertion is the WHOLE decision dict for
    every band, not a status, because a reason that moved would mean the band changed instrument.

    Pinned as literal text rather than compared against a second code path: a control that recomputes
    the expected value with the code under test cannot fail (§🧾, a threshold derived from the data it
    judges). These five strings were measured against `origin/main` before the change."""
    _ecg(tmp_path)
    _seams(tmp_path)
    _runs(tmp_path, "ECG")
    _runs(tmp_path, "ACC")
    _audit(tmp_path)
    bands = _bands(tmp_path)[H10["name"]]["bands"]
    assert bands["continuity"] == {"status": "PASS", "reason": None}
    assert bands["completeness"] == {"status": "PASS", "reason": None}
    assert bands["validity"] == {"status": "PASS", "reason": None}
    assert bands["clocks"] == {"status": "PASS", "reason": None}
    assert bands["timebase"] == {
        "status": "PASS",
        "reason": (
            f"`{BASE}_ECG.txt`: axis is an independent clock at +0 ppm over 3 min; "
            "the A5 tripwire found no unrecorded shift (seam sidecar + journal clock events + CLOCKSYNC.csv)"
        ),
    }, bands["timebase"]


# ── §3.4 continuity: a pause the daemon DECLARES is explained, not a regression ─────────────────────
#
# 🔴 OWNER RULING 2026-10-03, "No, if declared". The H10/Verity offline-recording op pauses live capture
# and the journal names it with its reason; that is the system declaring its own discontinuity, and §∅
# puts annotation — not refusal — on the reduced-coverage side of the line. The pause still counts toward
# the LOSS bar, which is a different consumer.


def test_a_DECLARED_PAUSE_inside_the_worn_interval_PASSES_and_the_BAND_NAMES_IT(tmp_path):
    """The 2026-10-01 H10 plant: one 11 s gap at 20:44:53 whose cause the journal declared. It passes,
    and the reason says so — a band that passed SILENTLY over a known discontinuity would make a healthy
    night unauditable later, which is the half of §∅ that annotates rather than refuses."""
    out = _cont(tmp_path, gaps=[("2026-09-20T23:01:00", 11.0, si.DECLARED_PAUSE)])
    assert out["status"] == "PASS", out
    assert out["reason"] == (
        f"explained discontinuity: 1 declared pause(s), 11 s ({si.DECLARED_PAUSE}) inside the worn "
        "interval — counted toward the LOSS bar, not a band failure"
    ), out["reason"]


def test_an_UNDECLARED_DAEMON_GAP_still_FAILS_so_the_rule_is_NARROWED_not_HOLLOWED(tmp_path):
    """The control that binds. Two causes have now left the regression set — `DECLARED_PAUSE` on the
    2026-10-03 ruling and `RESTART` on the 2026-10-13 one — and the set must still work: a clock re-sync
    inside a worn recording is a fixed mechanism recurring, and it still fails.

    ⚠️ The control this unit was first specified with does NOT bind, measured on origin/main: the SAME
    gap "with no recorded cause" already PASSED before the change, because an uncaused 11 s gap goes down
    the UNATTRIBUTED path, which judges totals (60 s) and counts (5) rather than this gap. A control that
    passes both before and after proves nothing, so the real undeclared case is the one below."""
    out = _cont(tmp_path, gaps=[("2026-09-20T23:01:00", 11.0, "daemon:clock re-sync")])
    assert out == {"status": "FAIL", "reason": "daemon regression inside the worn interval: daemon:clock re-sync"}


def test_a_DECLARED_PAUSE_cannot_SOFTEN_a_real_regression_beside_it(tmp_path):
    """The annotation sits at the PASS, so every rule above still decides first. A night carrying both a
    declared pause and a real regression FAILS on the regression — the pause can only ever turn a BARE
    pass into a reasoned one, never a FAIL into a pass."""
    out = _cont(
        tmp_path,
        gaps=[
            ("2026-09-20T23:01:00", 11.0, si.DECLARED_PAUSE),
            ("2026-09-20T23:01:30", 9.0, "daemon:clock re-sync"),
        ],
    )
    assert out["status"] == "FAIL", out
    assert "daemon:clock re-sync" in out["reason"]
    assert "explained discontinuity" not in out["reason"]


def test_a_GAP_WITH_NO_JOURNAL_AT_ALL_is_still_UNKNOWN_which_is_the_undeclared_case(tmp_path):
    """THE REAL "undeclared" CONTROL. A cause label exists only because the journal declared it, so the
    way a pause can be undeclared is for the journal not to be there — and that is UNKNOWN, unchanged:
    a gap nobody can attribute is not a gap anybody has explained (§∅, a named reason not a borrowed one)."""
    out = _cont(tmp_path, gaps=[("2026-09-20T23:01:00", 11.0, "unattributed (no journal)")])
    assert out == {
        "status": "UNKNOWN",
        "reason": "a gap inside the worn interval is unattributed for want of a journal",
    }


def test_the_DECLARED_PAUSE_is_STILL_COUNTED_by_the_LOSS_AUDIT(tmp_path):
    """The owner's other half: it does not fail the band AND it still counts as loss. The two live in
    different consumers — `by_cause` is the audit's accounting and the band is the verdict's — so the
    band change must leave the seconds where they were. Asserted on the audit's own projection."""
    import loss_audit

    at = dt.datetime(2026, 9, 20, 23, 1, 0)
    # `by_cause_of` reports MINUTES — measured, not assumed: an 11 s pause is 11/60 min there, and the
    # band's reason states the same pause in SECONDS. Two units for one quantity in two consumers, which
    # is worth writing down in the test that spans both.
    got = loss_audit.by_cause_of([(at, 11.0, si.DECLARED_PAUSE)])
    assert got == {si.DECLARED_PAUSE: 11.0 / 60.0}, got
    assert si.DECLARED_PAUSE not in si.DAEMON_REGRESSION, "the band no longer fails it"
    assert si.RESTART not in si.DAEMON_REGRESSION, "nor this one, on the owner's ruling of 2026-10-13"


# ── §3.4 continuity, the edges of the rules the declared-pause change sits beside ───────────────────
#
# Pre-existing survivors, surfaced because a 25-line change in `continuity` pulls the WHOLE function
# into the diff-scoped gate's view. The families are the ones #3245 drained one module over: a closed
# interval's two edges, a status word asserted nowhere, and a reason asserted by fragment.


def test_the_GAP_INTERVAL_IS_HALF_OPEN_closed_at_the_start_open_at_the_end(tmp_path):
    """`start <= at < end` — a gap starting exactly when the strap went on is INSIDE the worn interval,
    and so is one a millisecond before the worn end. A gap starting AT the worn end lost its seconds
    after the strap came off. Each edge needs its own plant: the band counts gaps by number as well as
    by seconds, so one dropped or added at an edge changes the verdict silently."""
    worn_start, worn_end = T0, dt.datetime.fromisoformat("2026-09-20T23:03:00")
    for at, where in (
        (worn_start, "the worn start"),
        (worn_end - dt.timedelta(milliseconds=1), "just before the worn end"),
    ):
        d = tmp_path / f"edge-{at:%H%M%S%f}"
        d.mkdir()
        out = _cont(d, gaps=[(at.isoformat(), 11.0, si.DECLARED_PAUSE)])
        assert out["reason"] and "explained discontinuity" in out["reason"], f"{where}: {out}"
    # and a gap at the worn end, or one millisecond outside either edge, is NOT counted
    for at, where in (
        (worn_start - dt.timedelta(milliseconds=1), "before the worn start"),
        (worn_end, "at the worn end"),
        (worn_end + dt.timedelta(milliseconds=1), "after the worn end"),
    ):
        d = tmp_path / f"out-{at:%H%M%S%f}"
        d.mkdir()
        out = _cont(d, gaps=[(at.isoformat(), 11.0, si.DECLARED_PAUSE)])
        assert out == {"status": "PASS", "reason": None}, f"{where}: {out}"


def test_the_AUDITED_FILE_MUST_COVER_the_worn_interval_at_BOTH_ENDS(tmp_path):
    """The 2026-09-10 defect's guard: the audit's one file was the previous night's tail, so its empty
    gap list meant nothing. The guard needs BOTH ends and it needs the STATUS, not just the wording —
    a decision is a status and a reason, and asserting the prose leaves the status word free."""
    out = _cont(tmp_path, file="some_other_night_ECG.txt")
    assert out["status"] == "UNKNOWN", out
    assert out["reason"] == (
        "the loss audit examined `some_other_night_ECG.txt`, which does not cover the worn interval"
    ), out["reason"]
    # The far end: the worn interval runs PAST the audited file's last row.
    late = tmp_path / "late"
    late.mkdir()
    out_late = _cont(late, end="2026-09-20T23:59:00")
    assert out_late["status"] == "UNKNOWN" and "does not cover" in out_late["reason"]
    # …and a file that ends EXACTLY at the worn end does cover it — `span[1] < end`, not `<=`.
    exact = tmp_path / "exact"
    exact.mkdir()
    _good_h10(exact)
    p = str(exact / f"{BASE}_ECG.txt")
    audit = json.loads((exact / "LOSS-AUDIT.json").read_text())
    dev = audit["devices"][H10["name"]]
    first, last = si.first_last(p)
    assert si.continuity(audit, dev, first, last, {p: (first, last)})["status"] == "PASS", "exact cover"


def test_an_UNREADABLE_JOURNAL_and_an_UNCOVERED_FILE_both_carry_the_STATUS_UNKNOWN(tmp_path):
    """Both refusals name their reason and both are UNKNOWN. §🧾: a decision is the pair, and a status
    word nothing asserts is a word that can be anything."""
    out = _cont(tmp_path, journal="unavailable — every gap is unattributed")
    assert out == {
        "status": "UNKNOWN",
        "reason": "the loss audit could not read the journal — no gap can be attributed",
    }


def test_the_LINK_FAIL_states_the_SECONDS_the_PERCENTAGE_and_the_bound_it_crossed(tmp_path):
    """`link drops N s = X %` — the numbers are the finding, and a reason asserted by fragment leaves
    every arithmetic mutation of the rest alive. 1.8 s over a 180 s worn interval is 1.0 %, which is
    exactly `LINK_MAX_FRACTION`, and the comparison is INCLUSIVE."""
    out = _cont(tmp_path, gaps=[("2026-09-20T23:01:00", 1.8, "link:timeout / not found")])
    assert out["status"] == "FAIL", out
    assert out["reason"] == "link drops 2 s = 1.0 % of the worn interval", out["reason"]
    under = tmp_path / "under"
    under.mkdir()
    assert _cont(under, gaps=[("2026-09-20T23:01:00", 1.7, "link:timeout / not found")]) == {
        "status": "PASS",
        "reason": None,
    }


def test_a_WORN_INTERVAL_OF_ONE_SECOND_still_divides(tmp_path):
    """`worn_s > 0` guards the division, and the bound is ZERO, not one: a one-second worn interval is
    absurd as a night and arithmetically fine, so the link fraction is computed over it rather than
    skipped. A guard at `> 1` would silently stop judging the shortest intervals."""
    _good_h10(tmp_path)
    p = str(tmp_path / f"{BASE}_ECG.txt")
    audit = json.loads((tmp_path / "LOSS-AUDIT.json").read_text())
    dev = audit["devices"][H10["name"]]
    dev["gaps"] = [{"at": T0.isoformat(), "s": 0.5, "cause": "link:dbus busy"}]
    one_sec = T0 + dt.timedelta(seconds=1)
    out = si.continuity(audit, dev, T0, one_sec, {p: (T0, one_sec)})
    assert out["status"] == "FAIL", f"0.5 s of link drop in a 1 s interval is 50 %: {out}"
    assert out["reason"] == "link drops 0 s = 50.0 % of the worn interval", out["reason"]


def test_an_AUDITED_FILE_WITH_NO_READABLE_STAMP_is_not_examined(tmp_path):
    """`span[0] is None` guards a file whose rows carry no parseable stamp, and it is REACHABLE: a night
    with TWO primaries passes `worn_interval` on the one that has stamps, so `spans` still holds a
    `(None, None)` entry for the other — and if the AUDIT examined that one, its empty gap list says
    nothing about the night. §∅: an unreadable span is absent, not a span of zero, and the band refuses
    with a named reason rather than scoring over it.

    The guard must also not be reordered into `and`: `None > start` raises TypeError, so an `and` here
    turns a refusal into a crash that takes the whole night's verdict with it."""
    _good_h10(tmp_path)
    good = str(tmp_path / f"{BASE}_ECG.txt")
    blind = str(tmp_path / f"{BASE}_ACC.txt")
    (tmp_path / f"{BASE}_ACC.txt").write_text("Phone timestamp;sensor timestamp [ns];X [mg]\nnot-a-stamp;1;2\n")
    assert si.first_last(blind) == (None, None), "the fixture's point: no parseable stamp"
    audit = json.loads((tmp_path / "LOSS-AUDIT.json").read_text())
    dev = dict(audit["devices"][H10["name"]], file=f"{BASE}_ACC.txt", gaps=[])
    spans = {good: si.first_last(good), blind: (None, None)}
    first, last = si.first_last(good)
    out = si.continuity(audit, dev, first, last, spans)
    assert out["status"] == "UNKNOWN", out
    assert out["reason"] == (f"the loss audit examined `{BASE}_ACC.txt`, which does not cover the worn interval"), out[
        "reason"
    ]


# ── §3.4 validity: an EMPTY SESSION is an absence, not an undecided band ────────────────────────────
#
# 🔴 LIVE ON THE BOX, 2026-10-04: `/api/state.solid` read UNKNOWN for the night on
# "Polar Sense — validity: `…20261004150633_PPGRUNS.txt` publishes no min_run". The Verity connected at
# 15:06 on its charger, battery 100 %, never worn, and opened a session whose `_PPG.txt` has 0 rows. The
# `min_run=` header is written at the FIRST run, so a session that recorded nothing leaves a 0-line
# sidecar — and the band, iterating every waveform file in the folder, returned UNKNOWN on it. With the
# night's real session landing in the same date folder, an empty file costs the first PASS-capable night.


def _session(d, stamp, rows=1, min_run=True, stream="PPG", model_base="Polar_VeritySense_0C301E3F"):
    """One Verity session: a `_PPG.txt` with `rows` data rows and its RUNS sidecar.

    `rows=0` is the box's empty session — 0 bytes on the mirror, not even a header — and its sidecar is
    0 lines because `min_run=` is written at the first run."""
    base = f"{model_base}_{stamp}"
    wav = d / f"{base}_{stream}.txt"
    if rows:
        wav.write_text(
            "Phone timestamp;sensor timestamp [ns];channel 0;channel 1;channel 2;ambient\n"
            + "".join(f"2026-10-04T23:{i // 60:02d}:{i % 60:02d}.000;{i * 7692307};5;5;5;0\n" for i in range(rows))
        )
        head = "# stream=ppg rule=stuck" + (" min_run=30" if min_run else "")
        (d / f"{base}_{stream}RUNS.txt").write_text(head + "\nPhone timestamp;stream\n" + _close_line(wav))
    else:
        wav.write_text("")  # 0 bytes, as the mirror's 30 zero-row files are
        (d / f"{base}_{stream}RUNS.txt").write_text("")  # 0 lines: no run, so no header
    return wav


def test_an_EMPTY_SESSION_is_EXCLUDED_from_validity_and_the_FULL_one_decides(tmp_path):
    """🔴 THE 10-04 PLANT. A folder holding a real session AND the charger's empty one: validity is
    decided on the full session and the empty one is listed as excluded, with the count stated. A
    session that recorded nothing has no validity to assess — UNKNOWN would say "we could not tell"
    about a file that never claimed to contain anything."""
    _session(tmp_path, "20261004213000", rows=5)
    _session(tmp_path, "20261004150633", rows=0)
    out = si.validity(str(tmp_path), "VeritySense")
    assert out["status"] == "PASS", out
    assert "1 waveform file(s) checked, 1 excluded as empty-session" in out["reason"], out["reason"]
    assert "20261004150633_PPG.txt" in out["reason"], "the excluded file is NAMED, not just counted"
    assert "recorded nothing has no validity to assess" in out["reason"]


def test_a_NON_EMPTY_file_whose_sidecar_LACKS_MIN_RUN_is_still_UNKNOWN(tmp_path):
    """🔴 THE CONTROL THAT MATTERS MOST, and the measurement says why. A sidecar with no `min_run=`
    beside a session that DID record is a real blind floor: we do not know what run length the stuck
    detector could see, so we cannot say the stream was checked.

    The mirror's 2787 waveform files partition as 30 zero-row · 115 with rows and a proper header ·
    **2642 with rows and NO SIDECAR AT ALL** (pre-#2950 writers, reported under this band's other
    reason) · and ZERO with a sidecar present but lacking `min_run`. So this exact shape does not occur
    on the mirror and the test is a CONSTRUCTED control — which is the point: keying the exclusion off
    the sidecar rather than the ROWS would sweep in those 2642, the historical majority."""
    _session(tmp_path, "20261004213000", rows=5, min_run=False)
    out = si.validity(str(tmp_path), "VeritySense")
    assert out["status"] == "UNKNOWN", out
    assert "publishes no min_run" in out["reason"], out["reason"]
    assert "blind floor is unknown" in out["reason"]


def test_a_NIGHT_OF_NOTHING_BUT_EMPTY_SESSIONS_is_UNKNOWN_not_PASS(tmp_path):
    """§∅ and the empty-denominator rule. Excluding every file leaves nothing checked, and a band that
    examined nothing has not passed — the same shape as `device_outcome`'s all-inapplicable device. The
    count is named so the two cases stay distinguishable in the verdict."""
    _session(tmp_path, "20261004150633", rows=0)
    _session(tmp_path, "20261004151204", rows=0)
    out = si.validity(str(tmp_path), "VeritySense")
    assert out["status"] == "UNKNOWN", out
    assert "no waveform file this night is judgeable yet: 2 empty session(s)" in out["reason"], out["reason"]


def test_a_CLEAN_NIGHT_WITH_NO_EMPTY_SESSION_still_PASSES_SILENTLY(tmp_path):
    """No exclusion, no reason: the band says nothing when there is nothing to say. A PASS that always
    carried prose would make the annotated case unreadable."""
    _session(tmp_path, "20261004213000", rows=5)
    assert si.validity(str(tmp_path), "VeritySense") == {"status": "PASS", "reason": None}


def test_row_state_STOPS_AT_THE_FIRST_ROW_and_reads_neither_comment_nor_header(tmp_path):
    """`row_state` is O(1) on a real stream — a night's ECG is ~160 MB and this reads one line of it. The
    writer's `# timebase=` comment and `Phone timestamp;…` header are the file saying what it WOULD
    contain, so neither counts as a sample."""
    p = tmp_path / "x.txt"
    p.write_text("")
    assert si.row_state(str(p)) == "empty", "0 bytes"
    p.write_text("Phone timestamp;sensor timestamp [ns];channel 0\n")
    assert si.row_state(str(p)) == "empty", "a header is not a sample"
    p.write_text("# timebase=host\nPhone timestamp;x\n")
    assert si.row_state(str(p)) == "empty", "nor is a comment"
    p.write_text("# timebase=host\nPhone timestamp;x\n\n   \n")
    assert si.row_state(str(p)) == "empty", "nor are blank lines"
    p.write_text("# timebase=host\nPhone timestamp;x\n2026-10-04T23:00:00.000;1\n")
    assert si.row_state(str(p)) == "rows"


def test_a_FILE_THE_READ_CANNOT_OPEN_IS_UNREADABLE_and_NEVER_EMPTY(tmp_path):
    """🔴 THE DEFECT THIS UNIT REPAIRS, PLANTED BOTH WAYS. This read answered a plain `bool` and caught
    `OSError` as `False`, so a waveform the audit could not open joined the `empty` list and the band
    reported it as `empty-session` — a reason that ASSERTS the session recorded nothing.

    Two fixtures, because the two causes read alike through a boolean and apart through a token: an
    absent path, and a DIRECTORY named like a waveform file. The second is what reaches the band —
    `stream_files` globs without an `isfile` filter, so a directory is enumerated and the open raises
    `IsADirectoryError`, an `OSError` subclass. It needs no `chmod`, so it plants the same way for root."""
    assert si.row_state(str(tmp_path / "absent.txt")) == "unreadable", "absent is not empty"
    d = tmp_path / "Polar_VeritySense_0C301E3F_20261004213000_ACC.txt"
    d.mkdir()
    assert si.row_state(str(d)) == "unreadable", "a directory holds no row and is not an empty session"


def test_an_UNREADABLE_WAVEFORM_REFUSES_THE_NIGHT_rather_than_counting_as_EMPTY(tmp_path):
    """The band states what it could not read and names the file. The old boolean folded this path into
    `empty`, so a night with one unreadable waveform and one real session PASSED and said the
    unreadable one `recorded nothing` — a manufactured count of zero over a file nobody examined."""
    _session(tmp_path, "20261004213000", rows=5)
    (tmp_path / "Polar_VeritySense_0C301E3F_20261004213000_ACC.txt").mkdir()
    out = si.validity(str(tmp_path), "VeritySense")
    assert out["status"] == "UNKNOWN", out
    assert "1 waveform file(s) cannot be read" in out["reason"], out["reason"]
    assert "_ACC.txt" in out["reason"], out["reason"]
    assert "empty-session" not in out["reason"], out["reason"]
    # TWO, because the count and the join separator sit inside an f-string and the mutation gate does
    # not demand a test for a token inside a literal. One file observes neither: `len(unreadable)`
    # could read a hardcoded 1 and the `", "` between names never appears. Both are what an operator
    # reads to size the problem, so both get a leg.
    (tmp_path / "Polar_VeritySense_0C301E3F_20261004213001_ACC.txt").mkdir()
    out = si.validity(str(tmp_path), "VeritySense")
    assert out["status"] == "UNKNOWN", out
    assert "2 waveform file(s) cannot be read" in out["reason"], out["reason"]
    assert "_20261004213000_ACC.txt, Polar" in out["reason"], "both names, comma-separated"


def test_a_SESSION_STILL_BEING_WRITTEN_is_NOT_YET_JUDGEABLE_never_UNKNOWN(tmp_path):
    """🔴 THE 19:37 RED, PLANTED. On 2026-10-04 a Verity session open since 19:08 was judged at 19:37
    and the night read UNKNOWN on `…_PPGRUNS.txt publishes no min_run`. The sidecar had not failed to
    state its rule: `_RunSidecar` writes that header into a 64 KB buffer at construction, and
    `StreamWriter.flush()` flushes the waveform and its `_RR` sibling but NOT `_runs` — so a live
    session's sidecar sits at 0 bytes until 64 KB of run rows accumulate or `close()` runs. The same
    file later carried `min_run=200` on line 1 and nine lines.

    PRESENT-AND-EMPTY is a different fact from ABSENT, and the two keep different answers: a 0-byte
    sidecar cannot survive a clean close, so it means live or torn; an absent one is the pre-#2950
    writers and keeps its own UNKNOWN. Verified against main in `/tmp/claude-1000/plants.py`: main
    returns UNKNOWN here."""
    full = _session(tmp_path, "20261004213000", rows=5)
    live = _session(tmp_path, "20261004190825", rows=5)
    (tmp_path / f"{live.name[: -len('.txt')]}RUNS.txt").write_text("")  # open("w") made it; nothing flushed
    out = si.validity(str(tmp_path), "VeritySense")
    assert out["status"] == "PASS", out
    assert "1 waveform file(s) checked" in out["reason"], out["reason"]
    assert "1 not yet judgeable, still being written" in out["reason"]
    # the WAVEFORM is named, not its sidecar: the waveform is the unit excluded from the band's
    # population, and `empty-session` names it the same way. The box's operator message named the
    # sidecar because that is what `validity` had refused on.
    assert "20261004190825_PPG.txt" in out["reason"], "the excluded waveform is NAMED"
    assert "in the writer's buffer, not absent" in out["reason"]
    assert full.exists()


def test_an_ABSENT_sidecar_keeps_its_OWN_UNKNOWN_and_is_not_mistaken_for_a_buffer(tmp_path):
    """The distinction the fix turns on, and the mirror is why it matters: 2642 of its 2787 waveform
    files have rows and NO SIDECAR AT ALL (pre-#2950), against ZERO with a sidecar present but empty.
    Folding present-and-empty into absent would sweep in that historical majority."""
    wav = _session(tmp_path, "20261004213000", rows=5)
    (tmp_path / f"{wav.name[: -len('.txt')]}RUNS.txt").unlink()
    out = si.validity(str(tmp_path), "VeritySense")
    assert out["status"] == "UNKNOWN", out
    assert "absent — absences not examined (#2950)" in out["reason"], out["reason"]


def test_a_NIGHT_OF_ONLY_LIVE_SESSIONS_is_UNKNOWN_and_says_which_kind(tmp_path):
    """Nothing judgeable leaves nothing checked, and a band that examined nothing has not passed — but
    the reason distinguishes an empty session from a live one, because they call for different actions:
    one is a session that recorded nothing, the other is a night still being recorded."""
    live = _session(tmp_path, "20261004190825", rows=5)
    (tmp_path / f"{live.name[: -len('.txt')]}RUNS.txt").write_text("")
    out = si.validity(str(tmp_path), "VeritySense")
    assert out["status"] == "UNKNOWN", out
    assert "0 empty session(s), 1 still being written" in out["reason"], out["reason"]


def test_ROW_STATE_and_the_SIDECAR_READER_both_DECLARE_their_encoding(tmp_path):
    """`encoding="utf-8"` asserted on the CALL for both readers this unit adds. `-X
    warn_default_encoding` with `-W error::EncodingWarning` makes every `open()` that leaves `encoding`
    unset — or explicitly None — raise, so the assertion holds on a UTF-8 machine and a C-locale one
    alike. A capture written on the box must read the same here.

    The in-process calls first are NOT redundant: mutmut picks which tests to run for a mutant from
    COVERAGE, and a subprocess is invisible to the tracer — without them these mutants read unkillable."""
    import subprocess
    import sys

    _session(tmp_path, "20261004213000", rows=3)
    wav = str(tmp_path / "Polar_VeritySense_0C301E3F_20261004213000_PPG.txt")
    assert si.row_state(wav) == "rows"
    assert si.validity(str(tmp_path), "VeritySense")["status"] == "PASS"
    src = (
        "import solid_night_inputs as si\n"
        f"assert si.row_state({wav!r}) == 'rows'\n"
        f"assert si.validity({str(tmp_path)!r}, 'VeritySense')['status'] == 'PASS'\n"
    )
    r = subprocess.run(
        [sys.executable, "-X", "warn_default_encoding", "-W", "error::EncodingWarning", "-c", src],
        capture_output=True,
        text=True,
        cwd=str(si.__file__).rsplit("/", 1)[0],
    )
    assert r.returncode == 0, r.stderr


def test_BOTH_READERS_REPLACE_an_undecodable_byte_rather_than_dying_on_it(tmp_path):
    """`errors="replace"`, killed IN PROCESS with a byte no UTF-8 decoder accepts. A capture file is
    device bytes: the O2Ring's `Pölar` spellings and a torn write both put non-UTF-8 in the stream, and
    the default `errors=None` is STRICT — a `UnicodeDecodeError` is not an `OSError`, so it would
    escape these readers and take the night's whole verdict with it rather than skipping a line.

    Both readers are covered because both open a file this unit put in the path: `row_state` the waveform
    and `validity` the sidecar."""
    _session(tmp_path, "20261004213000", rows=3)
    wav = tmp_path / "Polar_VeritySense_0C301E3F_20261004213000_PPG.txt"
    runs = tmp_path / "Polar_VeritySense_0C301E3F_20261004213000_PPGRUNS.txt"
    with open(wav, "wb") as fh:
        fh.write(b"Phone timestamp;x\n2026-10-04T23:00:00.000;\xff\xfe5\n")
    assert si.row_state(str(wav)) == "rows", "an undecodable byte is a row, not a crash"
    with open(runs, "wb") as fh:
        fh.write(b"# stream=ppg rule=stuck min_run=30 \xff\xfe\nPhone timestamp;stream\n")
        fh.write(b"# runs=0 errors=0 examined=1 channels=1\n")
    out = si.validity(str(tmp_path), "VeritySense")
    assert out["status"] == "PASS", out
    # and the other direction: the undecodable byte must not swallow the header the band reads for
    with open(runs, "wb") as fh:
        fh.write(b"# stream=ppg rule=stuck \xff\xfe\nPhone timestamp;stream\n")
    assert si.validity(str(tmp_path), "VeritySense")["status"] == "UNKNOWN", "no min_run is still UNKNOWN"


# ── validity reads the CLOSE LINE, and it looks for the stream of every sidecar ─────────────────────

_PPG_BASE = "Polar_VeritySense_0C301E3F_20261004213000_PPG"
_OPEN = "# stream=ppg rule=stuck min_run=30\nPhone timestamp;stream\n"


def _judge(d, runs_text, rows=5, age_s=3600.0):
    """`validity` over one Verity session whose sidecar holds `runs_text`, last written `age_s` ago."""
    wav = _session(d, "20261004213000", rows=rows)
    (d / f"{_PPG_BASE}RUNS.txt").write_text(runs_text)
    at = _time.time() - age_s
    os.utime(wav, (at, at))
    return si.validity(str(d), "VeritySense")


@pytest.mark.parametrize(
    "closes, fault",
    [
        ("", "no-close-line"),
        ("# runs=0 errors=3 examined=5 channels=1\n", "errors=3 examined=5 of 5"),
        ("# runs=0 errors=0 examined=4 channels=1\n", "errors=0 examined=4 of 5"),
        ("# runs=0 errors=0 examined=6 channels=1\n", "errors=0 examined=6 of 5"),
        # a resumed file: one line per episode, and `errors` of EITHER episode counts
        (
            "# runs=0 errors=1 examined=2 channels=1\n# runs=0 errors=2 examined=3 channels=1\n",
            "errors=3 examined=5 of 5",
        ),
        ("# runs=0 errors=0 examined=5 channels=3\n", "errors=0 examined=5 of 15"),
    ],
)
def test_a_SIDECAR_THAT_DOES_NOT_ACCOUNT_FOR_ITS_WAVEFORM_is_UNKNOWN(tmp_path, closes, fault):
    """#18916: the band read line 1 alone, so a sidecar that reported its own failure, and one that a
    kill cut before its close line, both read PASS."""
    assert _judge(tmp_path, _OPEN + closes) == {
        "status": "UNKNOWN",
        "reason": f"`{_PPG_BASE}RUNS.txt` does not account for its waveform: {fault}",
    }


@pytest.mark.parametrize(
    "closes",
    [
        "# runs=0 errors=0 examined=5 channels=1\n",
        "# runs=0 errors=0 examined=15 channels=3\n",
        "# runs=0 errors=0 examined=2 channels=1\n# runs=1 errors=0 examined=3 channels=1\n",
        # an episode that was fed nothing reports 0 channels, and it does not lower the count owed
        "# runs=0 errors=0 examined=10 channels=2\n# runs=0 errors=0 examined=0 channels=0\n",
    ],
)
def test_a_SIDECAR_THAT_ACCOUNTS_FOR_EVERY_SAMPLE_passes(tmp_path, closes):
    assert _judge(tmp_path, _OPEN + closes) == {"status": "PASS", "reason": None}


def test_a_WAVEFORM_WHOSE_ROWS_CANNOT_BE_COUNTED_is_UNKNOWN_not_a_match(tmp_path, monkeypatch):
    monkeypatch.setattr(si._wr, "_existing_rows", lambda path: None)
    out = _judge(tmp_path, _OPEN + "# runs=0 errors=0 examined=5 channels=1\n")
    assert out["status"] == "UNKNOWN"
    assert out["reason"].endswith("errors=0 examined=5 of unknown")


def test_a_SESSION_ON_THE_AIR_owes_no_close_line_yet(tmp_path, monkeypatch):
    """The header reaches the disk before the close when 64 KB of spans accumulate. A waveform that was
    written a moment ago is still being recorded; the same bytes an hour later are a torn sidecar."""
    now = 1_800_000_000.0
    monkeypatch.setattr(si._time, "time", lambda: now)
    wav = _session(tmp_path, "20261004213000", rows=5)
    (tmp_path / f"{_PPG_BASE}RUNS.txt").write_text(_OPEN)
    os.utime(wav, (now - si.SIDECAR_LIVE_S + 1,) * 2)
    assert si.validity(str(tmp_path), "VeritySense") == {
        "status": "UNKNOWN",
        "reason": "no waveform file this night is judgeable yet: 0 empty session(s), 1 still being written",
    }
    done = _session(tmp_path, "20261004190825", rows=5)
    assert si.validity(str(tmp_path), "VeritySense") == {
        "status": "PASS",
        "reason": f"1 waveform file(s) checked, 1 not yet judgeable, still being written ({wav.name}) — "
        "the RUNS close line comes when the writer closes",
    }
    orphan = tmp_path / "Polar_VeritySense_0C301E3F_20261004110000_SPO2RUNS.csv"
    orphan.write_text(_OPEN + _FED_NOTHING[1])
    assert si.validity(str(tmp_path), "VeritySense")["reason"].endswith(
        f"when the writer closes; 1 RUNS sidecar(s) of a writer that was fed nothing ({orphan.name})"
    )
    orphan.unlink()
    # two of them are both named, in order, and a buffered one is counted beside them
    (tmp_path / f"{done.name[: -len('.txt')]}RUNS.txt").write_text(_OPEN)
    os.utime(done, (now, now))
    _session(tmp_path, "20261004120000", rows=5)
    out = si.validity(str(tmp_path), "VeritySense")
    assert f"2 not yet judgeable, still being written ({done.name}, {wav.name})" in out["reason"]
    (tmp_path / "Polar_VeritySense_0C301E3F_20261004120000_PPGRUNS.txt").write_text("")
    assert si.validity(str(tmp_path), "VeritySense")["reason"].endswith("0 empty session(s), 3 still being written")
    # the edge itself is stale, and a FINISHED sidecar is judged however fresh its waveform is
    os.utime(wav, (now - si.SIDECAR_LIVE_S,) * 2)
    assert "no-close-line" in si.validity(str(tmp_path), "VeritySense")["reason"]


def test_a_REPORTED_ERROR_refuses_a_session_that_is_still_ON_THE_AIR(tmp_path, monkeypatch):
    """A later episode only adds to the error sum, so no wait clears it (#20011). A count that differs can
    be the old close line of a resumed file, and a missing close line can still come: both wait."""
    monkeypatch.setattr(si, "SIDECAR_LIVE_S", 1e9)
    _session(tmp_path, "20261004190825", rows=5)
    head = _OPEN + "# runs=0 errors=0 examined=2 channels=1\n"
    assert _judge(tmp_path, head)["status"] == "PASS"
    assert _judge(tmp_path, head + "# runs=0 errors=3 examined=3 channels=1\n") == {
        "status": "UNKNOWN",
        "reason": f"`{_PPG_BASE}RUNS.txt` does not account for its waveform: errors=3 examined=5 of 5",
    }
    rows = si._wr._existing_rows
    monkeypatch.setattr(si._wr, "_existing_rows", lambda path: None if "213000" in path else rows(path))
    assert _judge(tmp_path, head)["status"] == "PASS", "rows that cannot be counted now can be counted later"


def test_a_SIDECAR_WHOSE_STREAM_IS_GONE_is_UNKNOWN_when_it_examined_samples(tmp_path):
    """#18903, the reader half. The band starts from the streams, so a lost stream was not seen at all."""
    _session(tmp_path, "20261004213000", rows=5)
    gone = _session(tmp_path, "20261004190825", rows=5)
    gone.unlink()
    raw = tmp_path / "Polar_VeritySense_0C301E3F_20261004120000_PPIRUNS.csv"
    raw.write_text(_OPEN)  # no close line: it states no count, so it does not say that a sample is gone
    lost = (
        f"1 RUNS sidecar(s) have no stream beside them ({gone.name[:-4]}RUNS.txt) — "
        "the samples they examined are not in this night"
    )
    unstated = (
        f"1 RUNS sidecar(s) have no stream beside them and state no count ({raw.name}) — "
        "whether samples are lost is not known"
    )
    out = si.validity(str(tmp_path), "VeritySense")
    assert out == {"status": "UNKNOWN", "reason": f"{lost}; {unstated}"}
    raw.write_text("")  # a 0-byte orphan says no more than one with a header alone
    assert si.validity(str(tmp_path), "VeritySense") == out
    (tmp_path / f"{gone.name[:-4]}RUNS.txt").unlink()
    assert si.validity(str(tmp_path), "VeritySense") == {"status": "UNKNOWN", "reason": unstated}
    assert si.validity(str(tmp_path), "H10")["reason"].startswith("no waveform file"), "another device's loss"


_FED_NOTHING = [
    "# runs=0 errors=0 examined=0 channels=0\n",
    "# final rule=clock-gap examined=0 rows=0 unexamined=0 backward=0 errors=0\n",
    "# final rule=counter-gap examined=0 rows=0 unexamined=0 errors=0\n",
]


@pytest.mark.parametrize("last", _FED_NOTHING)
def test_a_SIDECAR_THAT_WAS_FED_NOTHING_is_NAMED_and_does_not_refuse_the_night(tmp_path, last):
    """Nights before the #18903 fix hold ring sidecars whose empty stream was pruned: 50 on the mirror,
    2026-11-20 to 2026-12-22, all of them with `examined=0`. No sample is lost there."""
    _session(tmp_path, "20261004213000", rows=5)
    names = [f"Polar_VeritySense_0C301E3F_2026100412000{i}_SPO2RUNS.csv" for i in range(2)]
    for n in reversed(names):
        (tmp_path / n).write_text(_OPEN + last * 2)
    assert si.validity(str(tmp_path), "VeritySense") == {
        "status": "PASS",
        "reason": f"1 waveform file(s) checked, 2 RUNS sidecar(s) of a writer that was fed nothing ({', '.join(names)})",
    }


def test_the_FED_NOTHING_lines_are_the_ones_the_WRITERS_close_on(tmp_path):
    """The first form of this test wrote a run-sidecar line into an SPO2RUNS file, a line no writer puts
    there. The check then refused 19 of 19 archived nights that held such a file."""
    w = si._wr
    paths = [str(tmp_path / f"s{i}.txt") for i in range(3)]
    sides = [w._RunSidecar(paths[0], "ppg", 30), w._ClockGapSidecar(paths[1], "spo2")]
    for i, side in enumerate([*sides, w._CounterGapSidecar(paths[2], "pleth")]):
        side.close()
        text = open(side.path, encoding="utf-8").read()
        assert text.endswith("\n" + _FED_NOTHING[i]), type(side).__name__
        assert si._samples_fed(side.path) == 0


@pytest.mark.parametrize("last", ["", "# final rule=clock-gap examined=0 rows=0 unexamined=0 backward=0 errors=0\n"])
def test_a_GAP_SIDECAR_that_examined_SAMPLES_is_a_LOST_stream(tmp_path, last):
    _session(tmp_path, "20261004213000", rows=5)
    name = "Polar_VeritySense_0C301E3F_20261004120000_SPO2RUNS.csv"
    fed = "# final rule=clock-gap examined=9 rows=0 unexamined=0 backward=0 errors=0\n"
    for text in (last + fed, fed + last):
        (tmp_path / name).write_text(_OPEN + text)
        out = si.validity(str(tmp_path), "VeritySense")
        assert out["status"] == "UNKNOWN"
        assert out["reason"].startswith(f"1 RUNS sidecar(s) have no stream beside them ({name})")
    (tmp_path / name).write_text(_OPEN + fed + fed)
    assert si._samples_fed(str(tmp_path / name)) == 18, "the count is over every episode"


def test_a_DAMAGED_ROW_in_a_RUNS_sidecar_does_not_hide_its_close_line(tmp_path):
    """A power loss can leave bytes that are not UTF-8. The close line after them still counts."""
    p = tmp_path / "s_PPGRUNS.txt"
    p.write_bytes(b"# head\n\xff\xfe;1\n# runs=0 errors=1 examined=5 channels=2\n")
    assert si.runs_sidecar.closes(str(p)) == [(1, 5, 2)]
    assert si._samples_fed(str(p)) == 5


@pytest.mark.parametrize("backwards", [False, True])
def test_the_NAMES_IN_THE_REASON_do_not_depend_on_the_order_of_the_DISK(tmp_path, monkeypatch, backwards):
    real = si.glob.glob
    monkeypatch.setattr(si.glob, "glob", lambda p: sorted(real(p), reverse=backwards))
    for count in ("", 7, 0):  # unstated, then lost, then unused
        closes = "" if count == "" else f"# runs=0 errors=0 examined={count} channels=1\n"
        names = [f"Polar_VeritySense_0C301E3F_2026100412000{i}_SPO2RUNS.csv" for i in range(3)]
        for n in names:
            (tmp_path / n).write_text(_OPEN + closes)
        _session(tmp_path, "20261004213000", rows=5)
        assert f"({', '.join(names)})" in si.validity(str(tmp_path), "VeritySense")["reason"]


def test_LIVE_SESSIONS_of_two_streams_are_named_in_ONE_order(tmp_path):
    """The band walks PPG before ACC, so the walk order is not the name order."""
    _session(tmp_path, "20261004213000", rows=5)
    ppg = _session(tmp_path, "20261004190825", rows=5)
    acc = _session(tmp_path, "20261004120000", rows=5, stream="ACC")
    for w in (ppg, acc):
        (tmp_path / f"{w.name[: -len('.txt')]}RUNS.txt").write_text(_OPEN)
    assert f"({acc.name}, {ppg.name})" in si.validity(str(tmp_path), "VeritySense")["reason"]


def test_a_LOST_STREAM_OF_ANOTHER_BAND_is_not_this_nights(tmp_path):
    """Membership is the file's own start stamp, for a sidecar as for a stream."""
    night = tmp_path / "2026-10-04"
    night.mkdir()
    _session(night, "20261004213000", rows=5)
    (night / "Polar_VeritySense_0C301E3F_20260901213000_PPGRUNS.txt").write_text(_OPEN)
    assert si.validity(str(night), "VeritySense")["status"] == "PASS"


def test_a_NIGHT_WITH_NO_WAVEFORM_AT_ALL_carries_the_STATUS_and_the_reason(tmp_path):
    """A decision is the pair (§🧾). This path had its prose asserted and its STATUS word free, so a
    mutant could publish `None` as the status and no test would see it."""
    out = si.validity(str(tmp_path), "VeritySense")
    assert out == {
        "status": "UNKNOWN",
        "reason": "no waveform file this night, so no sidecar could be checked",
    }


# ── THE RECORDING IS THE SCOPE (NIGHT-IS-THE-RECORDING-2026-10-05) ──────────────────────────────────


def _sess(d, stamp, stream="PPG", model="VeritySense", rows=3):
    """A session's primary file, named as the writer names it: prefix, serial, 14-digit START stamp."""
    pref = {"VeritySense": "Polar_VeritySense_0C301E3F", "H10": "Polar_H10_02849638"}[model]
    p = d / f"{pref}_{stamp}_{stream}.txt"
    p.write_text("Phone timestamp;x\n" + "".join(f"2026-10-04T00:00:0{i};1\n" for i in range(rows)))
    (d / f"{pref}_{stamp}_{stream}RUNS.txt").write_text("# stream=ppg rule=stuck min_run=30\n" + _close_line(p))
    return p


def test_THE_BAND_A_FOLDER_NAMES_COMES_FROM_NIGHTQC_not_a_second_copy(tmp_path):
    """ONE CONVENTION (owner, 2026-10-05). The band is `nightqc.night_band`'s answer, asked about the
    folder's own date — not a restatement of its edges here. If `_NIGHT_BEGIN_H` moves again, this moves
    with it, which is the whole point of the ruling."""
    import nightqc

    band = si.band_of(str(tmp_path / "2026-10-04"))
    probe = nightqc.floating_stamp_s("20261004230000")
    assert band == nightqc.night_band(probe), "the single implementation, not a copy"
    assert round(band[1] - band[0]) == (24 - nightqc._NIGHT_BEGIN_H + nightqc._NIGHT_END_H) * 3600
    assert si.band_of(str(tmp_path / "not-a-date")) is None


def test_THE_SCOPE_REACHES_FORWARD_to_the_mornings_folder(tmp_path):
    """A recording is judged in its FIRST session's folder, so the scope reaches to the NEXT day — the
    mirror image of `nightqc._prev_day_dir`, which is called from the folder holding the morning."""
    (tmp_path / "2026-10-04").mkdir()
    (tmp_path / "2026-10-05").mkdir()
    sc = si.recording_scope(str(tmp_path / "2026-10-04"))
    assert sc["ok"] is True
    assert sc["judged_dir"] == "2026-10-04"
    assert sc["searched_dirs"] == ["2026-10-04", "2026-10-05"], "forward, not backward"
    assert len(sc["searched_dirs"]) <= si.SCOPE_MAX_DIRS


def test_A_SCOPE_WITH_NO_NEXT_FOLDER_IS_ONE_FOLDER_and_still_ok(tmp_path):
    """61 of the mirror's 111 night recordings live in one folder. A missing next day is the ordinary
    case, not a failure."""
    (tmp_path / "2026-10-04").mkdir()
    sc = si.recording_scope(str(tmp_path / "2026-10-04"))
    assert sc["ok"] is True and sc["searched_dirs"] == ["2026-10-04"]


def test_A_FOLDER_THAT_IS_NOT_A_DATE_NAMES_NO_BAND_and_is_UNKNOWN_not_judged(tmp_path):
    """`captures/` also holds `stored/` and hundreds of session-id subdirectories. A judgement asked
    about one of those has no band to clip to, and says so rather than inventing one."""
    (tmp_path / "stored").mkdir()
    sc = si.recording_scope(str(tmp_path / "stored"))
    assert sc["ok"] is False
    assert "names no night band" in sc["reason"]
    assert sc["band"] is None


def test_THE_TWO_FOLDER_BOUND_IS_A_TRIPWIRE_THAT_MUST_NEVER_FIRE():
    """🔴 STRUCTURAL, AND ASSERTED BECAUSE A BOUND NOBODY CHECKS IS A BOUND NOBODY KEEPS. A band runs
    18:00 -> 10:00, so it touches exactly two calendar dates, so a band-clipped recording's sessions can
    only start in those two. Measured over the vigil mirror: 111 night recordings — 61 in one folder, 50
    in two, ZERO in three. The branch is kept so that if the premise ever changes the night goes UNKNOWN
    with its reason instead of being judged over a scope silently cut short."""
    assert si.SCOPE_MAX_DIRS == 2
    import nightqc

    width_h = 24 - nightqc._NIGHT_BEGIN_H + nightqc._NIGHT_END_H
    assert width_h <= 24, "a band wider than a day could touch three dates and break the bound"
    assert width_h / 24 < 2, "and the bound is two folders, so the band must stay inside two dates"


def test_A_SESSION_IS_ATTRIBUTED_BY_ITS_START_and_never_by_the_device_serial(tmp_path):
    """MEMBERSHIP, via `writers.file_stamp`. Its docstring records why a regex here would be wrong
    (audit F5): an unanchored 14-digit search takes the FIRST run in the name, which on
    `Polar_H10_20250101000000_20260725225058_ECG.txt` is the SERIAL — and it parses cleanly, so the file
    is silently keyed to a session eighteen months away. Two callers already shipped that bug."""
    band = si.band_of(str(tmp_path / "2026-10-04"))
    assert si.in_band("Polar_H10_20250101000000_20261004220000_ECG.txt", band) is True
    assert si.in_band("Polar_H10_20250101000000_20261004120000_ECG.txt", band) is False
    assert si.in_band("no-stamp-at-all.txt", band) is True, "a file with no start is not ours to exclude"


def test_THE_19_08_SPLIT_AND_THE_04_17_MORNING_LAND_IN_ONE_RECORDING(tmp_path):
    """🔴 #3290's measured case. On 2026-10-04 the Verity donned at 19:08 and banded to 10-03 while the
    ring (22:00) and the H10 (22:02) banded to 10-04 — one recording split at the band layer. And the
    night's morning half (to 04:17) is filed in the NEXT folder. All of it is one recording here."""
    band = si.band_of(str(tmp_path / "2026-10-04"))
    for stamp in ("20261004190825", "20261004220000", "20261004220200", "20261005041700"):
        assert si.in_band(f"Polar_H10_02849638_{stamp}_ECG.txt", band) is True, stamp
    # and the daytime session of the same folder is NOT part of it
    assert si.in_band("Polar_VeritySense_0C301E3F_20261004095250_PPG.txt", band) is False


def test_PRIMARIES_ARE_POOLED_ACROSS_THE_RECORDING_and_filtered_by_band(tmp_path):
    """The whole scope change in one assertion: the evening half in the judged folder, the morning half
    in the next, a daytime session in each — and `stream_files` returns exactly the recording.

    Measured equivalent on real data: judging `2026-10-03` on the vigil mirror finds 0 primaries on
    `origin/main` (the night's sessions are filed in `2026-10-04`) and the actual cross-midnight
    recording here. The folder is not the recording in EITHER direction."""
    d4 = tmp_path / "2026-10-04"
    d5 = tmp_path / "2026-10-05"
    d4.mkdir()
    d5.mkdir()
    _sess(d4, "20261004220000")  # evening: in
    _sess(d5, "20261005041700")  # morning:  in
    _sess(d4, "20261004095250")  # daytime before the band opens: out
    _sess(d5, "20261005143000")  # next afternoon, past the band's end: out
    got = sorted(os.path.basename(p) for p in si.stream_files(str(d4), "VeritySense", "PPG"))
    assert got == [
        "Polar_VeritySense_0C301E3F_20261004220000_PPG.txt",
        "Polar_VeritySense_0C301E3F_20261005041700_PPG.txt",
    ], got


def test_THE_WORN_INTERVAL_IS_TRUNCATED_AT_THE_BAND_EDGES(tmp_path):
    """🔴 THE SECOND MEANING OF "CLIPPED", and the one a first pass missed. `completeness` takes its
    denominator from `rate x (end - start)`, so the worn interval IS the denominator. Membership decided
    WHICH files; truncation decides HOW LONG. A first clipped run that used membership alone reported a
    night span of 32.95 h — impossible inside a 16 h band, and the 46.25 % over-wide denominator
    reappearing one layer in. 9 of the mirror's 111 night recordings have a raw extent leaving their band."""
    nd = str(tmp_path / "2026-10-04")
    (tmp_path / "2026-10-04").mkdir()
    lo, hi = (si._band_civil(t) for t in si.band_of(nd))
    # a session that starts inside the band and runs eight hours past its end
    s, e, cut = si._truncate_to_band(nd, lo + dt.timedelta(hours=2), hi + dt.timedelta(hours=8))
    assert cut is True
    assert s == lo + dt.timedelta(hours=2) and e == hi, "the end is clipped, the start is untouched"
    assert (e - s).total_seconds() <= (hi - lo).total_seconds()
    # one wholly inside is returned unchanged and not reported as truncated
    s2, e2, cut2 = si._truncate_to_band(nd, lo + dt.timedelta(hours=1), lo + dt.timedelta(hours=9))
    assert cut2 is False and s2 == lo + dt.timedelta(hours=1)
    # one wholly OUTSIDE its band is no part of this night at all
    s3, e3, cut3 = si._truncate_to_band(nd, hi + dt.timedelta(hours=1), hi + dt.timedelta(hours=3))
    assert (s3, e3) == (None, None) and cut3 is True


def test_A_TRUNCATED_SPAN_NEVER_EXCEEDS_THE_BAND_WIDTH(tmp_path):
    """The invariant behind the measurement: truncated spans came out p50 7.76 h, p95 14.75 h, max
    exactly 16.00 h with none over. Asserted rather than trusted."""
    nd = str(tmp_path / "2026-10-04")
    (tmp_path / "2026-10-04").mkdir()
    band = si.band_of(nd)
    width = band[1] - band[0]
    lo = dt.datetime.fromtimestamp(band[0])
    for off_start, off_end in ((-5, 30), (0, 16), (-1, 1), (3, 50)):
        s, e, _c = si._truncate_to_band(nd, lo + dt.timedelta(hours=off_start), lo + dt.timedelta(hours=off_end))
        if s is not None:
            assert (e - s).total_seconds() <= width + 1e-6, (off_start, off_end)


def test_THE_WEAR_END_IS_TAKEN_FROM_THE_MORNINGS_AUDIT_when_it_is_later(tmp_path):
    """A recording spanning two folders has two `LOSS-AUDIT.json`, and the doff of a night that ended at
    04:17 is recorded in the MORNING folder's. The judged folder's audit stays the base — it holds the
    journal and the gap rows this night was audited against — and only `wear` is taken forward."""
    d4 = tmp_path / "2026-10-04"
    d5 = tmp_path / "2026-10-05"
    d4.mkdir()
    d5.mkdir()
    dev = "Polar H10 02849638"
    (d4 / si.LOSS_AUDIT_NAME).write_text(
        json.dumps(
            {
                "journal": "ok",
                "devices": {
                    dev: {
                        "wear": {"available": True, "worn_end": {"at": "2026-10-04T23:59:00", "reason": "doff"}},
                        "gaps": [{"at": "2026-10-04T23:00:00", "s": 12.0, "file": "evening.txt"}],
                        "file": "a",
                    }
                },
            }
        )
    )
    (d5 / si.LOSS_AUDIT_NAME).write_text(
        json.dumps(
            {
                "journal": "ok",
                "devices": {
                    dev: {
                        "wear": {"available": True, "worn_end": {"at": "2026-10-05T04:17:00", "reason": "doff"}},
                        "gaps": [{"at": "2026-10-05T00:10:00", "s": 9.0, "file": "morning.txt"}],
                        "file": "b",
                    }
                },
            }
        )
    )
    pooled = si._pooled_audit(str(d4))
    assert pooled["devices"][dev]["wear"]["worn_end"]["at"] == "2026-10-05T04:17:00", "the later doff wins"
    assert pooled["devices"][dev]["wear_from"] == "2026-10-05", "and it says where it came from"
    # 🔴 THIS ASSERTION CHANGED DELIBERATELY. #3297 left `gaps` UNMERGED and said so: the rows are
    # measured against one named file, and concatenating two folders' would attribute one file's gaps to
    # another's timeline. Its residue row
    # (`2026-10-05-cross-folder-continuity-sees-only-the-judged-folders-gaps`) is what this unit closes:
    # rows merge BY FILE IDENTITY — each already names its `file`, and a filename carries its own
    # 14-digit session start — and the row from the morning folder is stamped with the folder it came
    # from. `file`, the single name the gaps were summarised under, still does NOT cross.
    merged = pooled["devices"][dev]["gaps"]
    assert [r.get("file") for r in merged] == ["evening.txt", "morning.txt"], merged
    assert merged[1]["folder"] == "2026-10-05", "a row from the next folder says which folder it is from"
    assert "folder" not in merged[0], "and a row from the judged folder needs no stamp"
    assert pooled["devices"][dev]["file"] == "a", "the summarised-under name does not cross"
    assert pooled["devices"][dev]["seam_unassessed"], "and the seam itself is reported, not assumed clean"


def test_A_ONE_FOLDER_RECORDING_READS_ITS_OWN_AUDIT_UNCHANGED(tmp_path):
    """The control: pooling must be a no-op when there is nothing to pool, byte for byte."""
    d4 = tmp_path / "2026-10-04"
    d4.mkdir()
    payload = {"journal": "ok", "devices": {"H10": {"wear": {"available": True}, "gaps": [1], "file": "a"}}}
    (d4 / si.LOSS_AUDIT_NAME).write_text(json.dumps(payload))
    assert si._pooled_audit(str(d4)) == payload


def test_NEXT_DAY_OF_A_NON_DATE_FOLDER_IS_NOTHING(tmp_path):
    """`stored/` and the session-id subdirectories have no next day, because they have no date."""
    assert si._next_day_dir(str(tmp_path / "stored")) is None
    assert si._next_day_dir(str(tmp_path / "2026-10-04")).endswith("2026-10-05")
    # and the month rolls, because `date` arithmetic does it and string arithmetic would not
    assert si._next_day_dir(str(tmp_path / "2026-10-31")).endswith("2026-11-01")


def test_A_MORNING_AUDIT_THAT_IS_UNREADABLE_OR_MALFORMED_LEAVES_THE_BASE_ALONE(tmp_path):
    """The pooling must not be able to damage the judged folder's own audit. Three shapes, each of which
    a real second folder can present: no audit at all, an audit that is not an object, and a device entry
    that is not an object."""
    d4 = tmp_path / "2026-10-04"
    d5 = tmp_path / "2026-10-05"
    d4.mkdir()
    d5.mkdir()
    base = {
        "journal": "ok",
        "devices": {"H10": {"wear": {"available": True, "worn_end": {"at": "2026-10-04T23:00:00"}}}},
    }
    (d4 / si.LOSS_AUDIT_NAME).write_text(json.dumps(base))

    (d5 / si.LOSS_AUDIT_NAME).write_text("[1, 2, 3]")  # valid JSON, not an audit object
    assert si._pooled_audit(str(d4)) == base

    (d5 / si.LOSS_AUDIT_NAME).write_text(json.dumps({"devices": {"H10": "not-an-object"}}))
    assert si._pooled_audit(str(d4)) == base

    (d5 / si.LOSS_AUDIT_NAME).write_text("{ not json at all")
    assert si._pooled_audit(str(d4)) == base


def test_AN_EARLIER_OR_ABSENT_MORNING_DOFF_DOES_NOT_REPLACE_A_LATER_ONE(tmp_path):
    """Only a LATER doff wins. A second folder whose audit states an earlier end — or states none —
    must not pull the recording's end backwards, which would shrink the denominator instead of widening
    it and read as better completeness than the night earned."""
    d4 = tmp_path / "2026-10-04"
    d5 = tmp_path / "2026-10-05"
    d4.mkdir()
    d5.mkdir()
    dev = "H10"
    late = {"available": True, "worn_end": {"at": "2026-10-05T04:17:00", "reason": "doff"}}
    (d4 / si.LOSS_AUDIT_NAME).write_text(json.dumps({"journal": "ok", "devices": {dev: {"wear": late}}}))
    (d5 / si.LOSS_AUDIT_NAME).write_text(
        json.dumps({"devices": {dev: {"wear": {"available": True, "worn_end": {"at": "2026-10-05T01:00:00"}}}}})
    )
    assert si._pooled_audit(str(d4))["devices"][dev]["wear"] == late, "the earlier end loses"
    assert "wear_from" not in si._pooled_audit(str(d4))["devices"][dev]

    (d5 / si.LOSS_AUDIT_NAME).write_text(json.dumps({"devices": {dev: {"gaps": []}}}))  # no wear at all
    assert si._pooled_audit(str(d4))["devices"][dev]["wear"] == late

    # a device the judged folder never saw is still ADOPTED from the morning: it was worn, in this band
    (d5 / si.LOSS_AUDIT_NAME).write_text(
        json.dumps(
            {"devices": {"VeritySense": {"wear": {"available": True, "worn_end": {"at": "2026-10-05T04:00:00"}}}}}
        )
    )
    pooled = si._pooled_audit(str(d4))
    assert pooled["devices"]["VeritySense"]["wear_from"] == "2026-10-05"


def test_THE_SCOPE_COUNTS_THE_FILES_IT_ADMITS_per_folder_and_in_total(tmp_path):
    """🔴 `data_files` SHIPPED AS A LITERAL 0 and three mutants of it survived the gate — nothing read it
    because there was nothing to read. A field fixed at zero is a count nobody took, which is the §∅ bug
    this file exists to refuse. It is counted now, and the per-folder split is what makes a cross-folder
    recording legible: `searched_dirs` says where the judgement looked, this says what it found there."""
    d4, d5 = tmp_path / "2026-10-04", tmp_path / "2026-10-05"
    d4.mkdir()
    d5.mkdir()
    (d4 / "Polar_H10_02849638_20261004220000_ECG.txt").write_text("x")
    (d4 / "Polar_H10_02849638_20261004095250_ECG.txt").write_text("x")  # daytime: not admitted
    (d5 / "Polar_H10_02849638_20261005041700_ECG.txt").write_text("x")
    sc = si.recording_scope(str(d4))
    assert sc["data_files"] == 2, sc
    assert sc["data_files_per_dir"] == {"2026-10-04": 1, "2026-10-05": 1}
    assert sc["data_files"] == sum(sc["data_files_per_dir"].values()), "the total IS the parts"
    # An empty scope counts zero, and that zero was MEASURED — the distinction the literal destroyed.
    # The judged folder is always in scope even when it holds nothing, so it appears with its own 0:
    # "I looked here and found none" is a different statement from "I did not look", and the per-folder
    # split is where the difference is visible.
    empty = si.recording_scope(str(tmp_path / "2026-11-01"))
    assert empty["data_files"] == 0
    assert empty["data_files_per_dir"] == {"2026-11-01": 0}, "looked, found none — not absent from the map"


def test_A_NON_DATE_FOLDER_SCOPE_IS_NOT_OK_and_carries_no_dirs(tmp_path):
    """`ok: False` asserted on the branch itself: a scope that cannot be delimited must not read as
    resolved, or `compose` judges the night over it."""
    (tmp_path / "stored").mkdir()
    sc = si.recording_scope(str(tmp_path / "stored"))
    assert sc["ok"] is False and sc["band"] is None
    assert sc["span"] is None and sc["daytime"] == []
    assert sc["data_files"] == 0
    assert "dirs" not in sc, "an unresolved scope offers no folders to read"
    assert si._scope_dirs(str(tmp_path / "stored")) == [str(tmp_path / "stored")], "falls back to itself"


def test_A_TRAILING_SLASH_NEVER_CHANGES_THE_SCOPE(tmp_path):
    """`rstrip("/")` in four places, and `lstrip` would turn an absolute path into a relative one while
    leaving the trailing slash — so `basename` returns "" and the scope names a folder called nothing.
    The daemon joins paths from config and a config value ending in a separator is ordinary."""
    (tmp_path / "2026-10-04").mkdir()
    bare = si.recording_scope(str(tmp_path / "2026-10-04"))
    slashed = si.recording_scope(str(tmp_path / "2026-10-04") + "/")
    assert slashed["judged_dir"] == "2026-10-04" == bare["judged_dir"]
    assert slashed["searched_dirs"] == bare["searched_dirs"]
    assert si._scope_dirs(str(tmp_path / "2026-10-04") + "/") == si._scope_dirs(str(tmp_path / "2026-10-04"))
    assert si._next_day_dir(str(tmp_path / "2026-10-04") + "/").endswith("2026-10-05")
    assert si.band_of(str(tmp_path / "2026-10-04") + "/") == si.band_of(str(tmp_path / "2026-10-04"))


def test_THE_BAND_IS_HALF_OPEN_at_both_edges(tmp_path):
    """`band[0] <= t < band[1]`. The edges are where a session is assigned to one night or the next, so
    both comparisons carry a whole night: 18:00:00 exactly opens this band, and 10:00:00 exactly belongs
    to the next one, not to this."""
    band = si.band_of(str(tmp_path / "2026-10-04"))
    lo, hi = (si._band_civil(t) for t in band)
    at = lambda d: f"Polar_H10_02849638_{d:%Y%m%d%H%M%S}_ECG.txt"
    assert si.in_band(at(lo), band) is True, "18:00:00 exactly IS this night"
    assert si.in_band(at(lo - dt.timedelta(seconds=1)), band) is False
    assert si.in_band(at(hi), band) is False, "10:00:00 exactly is the NEXT night"
    assert si.in_band(at(hi - dt.timedelta(seconds=1)), band) is True


def test_THE_NEXT_DAY_FOLDER_IS_A_SIBLING_not_a_child(tmp_path):
    """`os.path.dirname` then join: the next day sits BESIDE this folder under `captures/`, and a mutant
    that drops the dirname would look for it inside the night itself."""
    (tmp_path / "2026-10-04").mkdir()
    nxt = si._next_day_dir(str(tmp_path / "2026-10-04"))
    assert nxt == str(tmp_path / "2026-10-05")
    assert os.path.dirname(nxt) == str(tmp_path), "a sibling of the judged folder"


def test_TRUNCATION_NEEDS_BOTH_ENDS_and_reports_honestly_when_it_did_nothing(tmp_path):
    """`band is None or start is None or end is None` — ALL THREE, because a half-open interval cannot
    be clipped: with `and`, a start of None and a real end would fall through to `max(None, lo)`. And an
    interval already inside its band reports `truncated=False`, which is what tells a reader the span is
    the recording's own and not a clipped remnant."""
    nd = str(tmp_path / "2026-10-04")
    (tmp_path / "2026-10-04").mkdir()
    lo = si._band_civil(si.band_of(nd)[0])
    assert si._truncate_to_band(nd, None, lo + dt.timedelta(hours=2)) == (None, lo + dt.timedelta(hours=2), False)
    assert si._truncate_to_band(nd, lo + dt.timedelta(hours=2), None) == (lo + dt.timedelta(hours=2), None, False)
    assert si._truncate_to_band(str(tmp_path / "stored"), lo, lo) == (lo, lo, False), "no band, no truncation"
    s, e, cut = si._truncate_to_band(nd, lo + dt.timedelta(hours=1), lo + dt.timedelta(hours=2))
    assert cut is False, "untouched means untouched, and a reader relies on that"


def test_AN_INTERVAL_THAT_ENDS_EXACTLY_WHERE_IT_STARTS_IS_NOT_THIS_NIGHT(tmp_path):
    """`new_end <= new_start`, not `<`. A zero-length interval is no part of the night: it would make the
    completeness denominator zero and the band would divide by it."""
    nd = str(tmp_path / "2026-10-04")
    (tmp_path / "2026-10-04").mkdir()
    lo, hi = (si._band_civil(t) for t in si.band_of(nd))
    assert si._truncate_to_band(nd, hi, hi + dt.timedelta(hours=1)) == (None, None, True), "clipped to zero"
    assert si._truncate_to_band(nd, lo - dt.timedelta(hours=2), lo) == (None, None, True)


def test_THE_BAND_PROBE_IS_INSIDE_THE_FOLDERS_OWN_NIGHT(tmp_path):
    """`time(23, 0)` — the hour asked of `nightqc.night_band`. It has to be an hour that lies in the
    folder's OWN band under any plausible lower edge, and the minutes must not drift it: 23:00 on date D
    is inside `[D 18:00, D+1 10:00)` and would still be for any begin hour at or before 23:00."""
    import nightqc

    band = si.band_of(str(tmp_path / "2026-10-04"))
    probe = nightqc.floating_stamp_s("20261004230000")
    assert band[0] <= probe < band[1], "the probe must fall inside the band it is asking about"
    # UTC, because the edge is FLOATING (`nightqc._floating_band`): a naive decode reads it through
    # the reader's zone and names a different date either side of the offset.
    assert dt.datetime.fromtimestamp(band[0], dt.timezone.utc).date() == dt.date(2026, 10, 4), "anchor on THIS date"


def test_POOLING_NEEDS_A_BASE_AND_A_SECOND_FOLDER_not_either(tmp_path):
    """`base is None or len(dirs) < 2` — OR, not AND. With `and`, a judged folder whose own audit is
    missing would fall through into the merge loop and `base.setdefault` on None would raise, losing the
    night's verdict entirely to an audit that simply was not there yet."""
    d4, d5 = tmp_path / "2026-10-04", tmp_path / "2026-10-05"
    d4.mkdir()
    d5.mkdir()
    (d5 / si.LOSS_AUDIT_NAME).write_text(json.dumps({"devices": {"H10": {"wear": {"available": True}}}}))
    assert si._pooled_audit(str(d4)) is None, "no base audit: nothing to pool INTO, and no crash"
    # and the mirror case: a base with no second folder is returned as it is
    only = tmp_path / "2026-11-01"
    only.mkdir()
    payload = {"journal": "ok", "devices": {}}
    (only / si.LOSS_AUDIT_NAME).write_text(json.dumps(payload))
    assert si._pooled_audit(str(only)) == payload


def test_ONE_UNUSABLE_DEVICE_ENTRY_DOES_NOT_ABANDON_THE_REST(tmp_path):
    """`continue`, not `break`. A second folder's audit may carry one malformed device entry beside good
    ones, and stopping at the first would silently drop every device after it — the morning doff of a
    device listed later would vanish because an earlier one was unreadable."""
    d4, d5 = tmp_path / "2026-10-04", tmp_path / "2026-10-05"
    d4.mkdir()
    d5.mkdir()
    (d4 / si.LOSS_AUDIT_NAME).write_text(json.dumps({"journal": "ok", "devices": {}}))
    (d5 / si.LOSS_AUDIT_NAME).write_text(
        json.dumps(
            {
                "devices": {
                    "aaa-bad": "not-an-object",
                    "zzz-good": {"wear": {"available": True, "worn_end": {"at": "2026-10-05T04:17:00"}}},
                }
            }
        )
    )
    pooled = si._pooled_audit(str(d4))
    assert "zzz-good" in pooled["devices"], "the entry AFTER the bad one still arrives"
    assert pooled["devices"]["zzz-good"]["wear_from"] == "2026-10-05"


def test_AN_EQUAL_DOFF_IS_NOT_A_LATER_ONE(tmp_path):
    """`str(o_end) > str(b_end)`, strictly. Two folders stating the SAME end is the ordinary case for a
    recording whose doff both audits saw; adopting it again would rewrite `wear` and stamp a `wear_from`
    that claims the morning folder decided something it merely agreed with."""
    d4, d5 = tmp_path / "2026-10-04", tmp_path / "2026-10-05"
    d4.mkdir()
    d5.mkdir()
    same = {"available": True, "worn_end": {"at": "2026-10-05T04:17:00", "reason": "doff"}}
    (d4 / si.LOSS_AUDIT_NAME).write_text(json.dumps({"journal": "ok", "devices": {"H10": {"wear": dict(same)}}}))
    (d5 / si.LOSS_AUDIT_NAME).write_text(json.dumps({"devices": {"H10": {"wear": dict(same)}}}))
    pooled = si._pooled_audit(str(d4))
    assert "wear_from" not in pooled["devices"]["H10"], "agreement is not a later doff"


def test_POOLING_WRITES_INTO_THE_DEVICES_MAP_it_was_given(tmp_path):
    """`setdefault("devices", {})` — the default has to be a MAP. With None, adopting a device the judged
    folder never listed would raise on the next `setdefault`, which is exactly the case pooling exists
    for: a device that only appears in the morning half."""
    d4, d5 = tmp_path / "2026-10-04", tmp_path / "2026-10-05"
    d4.mkdir()
    d5.mkdir()
    (d4 / si.LOSS_AUDIT_NAME).write_text(json.dumps({"journal": "ok"}))  # NO devices key at all
    (d5 / si.LOSS_AUDIT_NAME).write_text(
        json.dumps(
            {"devices": {"VeritySense": {"wear": {"available": True, "worn_end": {"at": "2026-10-05T04:00:00"}}}}}
        )
    )
    pooled = si._pooled_audit(str(d4))
    assert pooled["devices"]["VeritySense"]["wear_from"] == "2026-10-05"


def test_SEAM_AND_RTC_SIDECARS_ARE_POOLED_AND_BAND_FILTERED(tmp_path):
    """The other two enumeration sites. A clock record in the morning half belongs to this recording; one
    from the afternoon before it does not, and reading the folder alone gets both wrong at once."""
    d4, d5 = tmp_path / "2026-10-04", tmp_path / "2026-10-05"
    d4.mkdir()
    d5.mkdir()
    pref = "Polar_H10_02849638"
    hdr = "Phone timestamp;event;rtc_offset_s\n"
    (d4 / f"{pref}_20261004220000_RTCLOG.csv").write_text(hdr + "2026-10-04T22:00:01;read;0.4\n")
    (d5 / f"{pref}_20261005041700_RTCLOG.csv").write_text(hdr + "2026-10-05T04:17:01;read;0.5\n")
    (d4 / f"{pref}_20261004095250_RTCLOG.csv").write_text(hdr + "2026-10-04T09:52:51;read;9.9\n")
    band = si.band_of(str(d4))
    admitted = [
        f
        for d in si._scope_dirs(str(d4))
        for f in sorted(os.listdir(d))
        if f.endswith("_RTCLOG.csv") and si.in_band(os.path.join(d, f), band)
    ]
    assert admitted == [f"{pref}_20261004220000_RTCLOG.csv", f"{pref}_20261005041700_RTCLOG.csv"], admitted


def test_CLOCKS_IGNORES_A_SIDECAR_FROM_OUTSIDE_THE_BAND(tmp_path):
    """🔴 THE BAND FILTER ON THE CLOCK SIDECARS, which no existing test reached: the suite's other
    `clocks` cases use a bare `tmp_path`, so `band_of` is None and nothing is filtered. In a real
    date-named folder a seam sidecar from the AFTERNOON is not this night's clock evidence, and counting
    it would let a daytime session's comparison vouch for a night that never had one."""
    nd = tmp_path / "2026-09-20"
    nd.mkdir()
    # only an out-of-band sidecar (12:00, before the band opens): no clock evidence for this night
    _seams(nd, examined=50, name="Polar_H10_02849638_20260920120000")
    assert si.clocks(str(nd), "H10")["status"] == "UNKNOWN", "a daytime comparison is not this night's"
    # and an in-band one decides it
    _seams(nd, examined=50, name="Polar_H10_02849638_20260920230000")
    assert si.clocks(str(nd), "H10")["status"] == "PASS"


def test_CLOCKS_READS_THE_MORNING_HALFS_SIDECAR_TOO(tmp_path):
    """The other direction, and the reason pooling exists here: a recording's clock comparison may have
    been written after midnight, in the NEXT folder."""
    d4 = tmp_path / "2026-09-20"
    d5 = tmp_path / "2026-09-21"
    d4.mkdir()
    d5.mkdir()
    _seams(d5, examined=50, name="Polar_H10_02849638_20260921040000")  # 04:00, in the band
    assert si.clocks(str(d4), "H10")["status"] == "PASS", "the morning folder's sidecar is this night's"


def test_AN_OPTIONAL_DEVICE_WITH_ONLY_OUT_OF_BAND_FILES_DID_NOT_CAPTURE(tmp_path):
    """§3.2: an optional backup counts only on a night it captured. Its daytime files are not that night,
    so a device that ran at noon and not at all overnight must not be expected of the night — it would
    then be scored, and score UNKNOWN, against a night it never joined."""
    nd = tmp_path / "2026-09-20"
    nd.mkdir()
    opt = [{"name": "Polar H10 02849638", "model": "H10", "optional": True}]
    (nd / "Polar_H10_02849638_20260920120000_ECG.txt").write_text("x")  # noon only
    assert si.expected_devices(str(nd), opt) == [], "a noon-only backup did not capture this night"
    (nd / "Polar_H10_02849638_20260920230000_ECG.txt").write_text("x")  # and now it did
    assert len(si.expected_devices(str(nd), opt)) == 1


def test_AN_OPTIONAL_DEVICE_THAT_ONLY_RAN_AFTER_MIDNIGHT_DID_CAPTURE(tmp_path):
    """The pooled half of the same rule: a backup brought in at 02:00 captured this night, and asking
    the judged folder alone would witness it as absent."""
    d4 = tmp_path / "2026-09-20"
    d5 = tmp_path / "2026-09-21"
    d4.mkdir()
    d5.mkdir()
    (d5 / "Polar_H10_02849638_20260921020000_ECG.txt").write_text("x")
    opt = [{"name": "Polar H10 02849638", "model": "H10", "optional": True}]
    assert len(si.expected_devices(str(d4), opt)) == 1


def test_THE_FILE_COUNT_IS_KEYED_BY_PREFIX_AND_BY_NAME(tmp_path):
    """`_scope_file_count` globs each model's PREFIX and keys the set on each file's BASENAME. Dropping
    the prefix would count every file in the folder — verdicts, audits, logs — and keying on anything
    constant would collapse them all to one."""
    nd = tmp_path / "2026-10-04"
    nd.mkdir()
    (nd / "Polar_H10_02849638_20261004220000_ECG.txt").write_text("x")
    (nd / "Polar_H10_02849638_20261004220000_ACC.txt").write_text("x")
    (nd / "SOLID-VERDICT.json").write_text("{}")  # not a capture file
    (nd / "watchdog.log").write_text("x")
    band = si.band_of(str(nd))
    assert si._scope_file_count(str(nd), band) == 2, "two capture files, and the verdict/log are not"


def test_A_NON_DATE_FOLDER_WITH_A_TRAILING_SLASH_STILL_FALLS_BACK_TO_ITSELF(tmp_path):
    """The `_scope_dirs` fallback runs only for an UNRESOLVED scope, so the trailing slash has to be
    stripped there too — otherwise the one folder it does read is spelled differently from every other
    path the judgement handles."""
    (tmp_path / "stored").mkdir()
    bare = str(tmp_path / "stored")
    assert si._scope_dirs(bare + "/") == [bare], "the fallback is the folder, without its slash"
    assert si._next_day_dir(bare + "/") is None


def test_THE_TRIPWIRE_FIRES_when_the_bound_is_crossed(tmp_path):
    """🔴 THE REFUSAL PATH, EXERCISED. Kestrel's ruling was "keep it, assert it" — but with the bound
    hard-coded the branch was unreachable, and an unreachable branch is one the mutation gate can neither
    kill nor excuse, so "asserted" would have been a word rather than a test. `max_dirs` is a parameter
    for exactly this: lowering it to 1 against a real two-folder scope fires the refusal.

    The bound stays 2 in production and is structural (a band touches two calendar dates), so nothing in
    the corpus can trip it — 111 night recordings, 61 in one folder, 50 in two, 0 in three."""
    d4, d5 = tmp_path / "2026-10-04", tmp_path / "2026-10-05"
    d4.mkdir()
    d5.mkdir()
    ok = si.recording_scope(str(d4))
    assert ok["ok"] is True and len(ok["searched_dirs"]) == 2, "two folders, inside the real bound"

    tripped = si.recording_scope(str(d4), max_dirs=1)
    assert tripped["ok"] is False, "crossing the bound REFUSES"
    assert "would span 2 folders and the bound is 1" in tripped["reason"], tripped["reason"]
    assert "refusing rather than judging a truncated scope" in tripped["reason"]
    assert tripped["searched_dirs"] == ["2026-10-04", "2026-10-05"], "it still says what it saw"
    assert tripped["judged_dir"] == "2026-10-04"
    assert tripped["data_files"] == 0, "and claims no count it did not take"
    assert tripped["band"] is not None, "the band was resolvable; the SCOPE was not"
    assert "dirs" not in tripped, "a refused scope offers no folders to read"


def test_THE_PRODUCTION_BOUND_IS_TWO(tmp_path):
    """The default is the structural bound, so a caller that passes nothing gets it."""
    assert si.SCOPE_MAX_DIRS == 2
    d4, d5, d6 = tmp_path / "2026-10-04", tmp_path / "2026-10-05", tmp_path / "2026-10-06"
    for d in (d4, d5, d6):
        d.mkdir()
    sc = si.recording_scope(str(d4))
    assert sc["ok"] is True
    assert sc["searched_dirs"] == ["2026-10-04", "2026-10-05"], "never reaches a third, even when it exists"


def test_A_TRAILING_SLASH_GIVES_THE_SIBLING_not_a_child(tmp_path):
    """`os.path.dirname(night_dir.rstrip("/"))` — the rstrip is what makes dirname step UP. With
    `rstrip(None)` the slash stays, dirname returns the night itself, and the next day is looked for
    INSIDE it: `/x/2026-10-04/2026-10-05`. Asserting `endswith` could not see that; the full path can."""
    (tmp_path / "2026-10-04").mkdir()
    assert si._next_day_dir(str(tmp_path / "2026-10-04") + "/") == str(tmp_path / "2026-10-05")
    assert si._next_day_dir(str(tmp_path / "2026-10-04")) == str(tmp_path / "2026-10-05")


def test_A_MALFORMED_DEVICE_ENTRY_BEFORE_A_GOOD_ONE_DOES_NOT_HIDE_IT(tmp_path):
    """`continue` in `expected_devices`, not `break`: a config list may carry a stray non-dict entry, and
    stopping there would silently drop every device configured after it — the night would then be judged
    against fewer devices than it expected and could still PASS."""
    nd = tmp_path / "2026-09-20"
    nd.mkdir()
    devices = ["not-a-dict", {"name": "Polar H10 02849638", "model": "H10"}]
    got = si.expected_devices(str(nd), devices)
    assert [d["name"] for d in got] == ["Polar H10 02849638"], got


def test_A_STAMPLESS_FILE_IS_ADMITTED_rather_than_silently_dropped(tmp_path):
    """`in_band` returns True for a file carrying no start stamp. It is not this function's call to
    exclude one: a file with no start has no membership to judge, and dropping it here would remove it
    from the night without any reason being recorded (§∅)."""
    band = si.band_of(str(tmp_path / "2026-10-04"))
    assert si.in_band("Polar_H10_02849638_ECG.txt", band) is True, "no stamp, no exclusion"
    assert si.in_band("README.md", band) is True
    assert si.in_band("Polar_H10_02849638_20261004120000_ECG.txt", band) is False, "a stamp IS judged"


def test_CLOCKS_RTC_READS_ARE_BAND_FILTERED_AND_POOLED(tmp_path):
    """🔴 THE RING'S RTC PATH, which the suite reached only through a bare `tmp_path` where `band_of` is
    None and nothing filters. A daytime RTC read is not this night's clock comparison, and a read taken
    after midnight is."""
    d4, d5 = tmp_path / "2026-09-20", tmp_path / "2026-09-21"
    d4.mkdir()
    d5.mkdir()
    pref = "Wellue_O2Ring-S_S8AW2100"
    hdr = "Phone timestamp;event;rtc_offset_s\n"
    # only a NOON log: no comparison belonging to this night
    (d4 / f"{pref}_20260920120000_RTCLOG.csv").write_text(hdr + "t;read;0.4\n")
    assert si.clocks(str(d4), "O2Ring-S")["status"] == "UNKNOWN", "a daytime read is not this night's"
    assert "no device-vs-host clock comparison" in si.clocks(str(d4), "O2Ring-S")["reason"]
    # a read in the MORNING half, in the next folder, is this night's and decides it
    (d5 / f"{pref}_20260921040000_RTCLOG.csv").write_text(hdr + "t;read;0.5\n")
    assert si.clocks(str(d4), "O2Ring-S")["status"] == "PASS", "the morning folder's read counts"


def test_CLOCKS_RTC_NEEDS_A_READ_WITH_A_NUMBER(tmp_path):
    """A `read` row whose offset field is empty measured nothing — `float("")` raises and the scan keeps
    looking. The row's own columns are split on `;` after stripping only the NEWLINE: `rstrip(None)`
    would eat a trailing field's spaces and `lstrip` would leave the newline on the last column, so a
    one-column file would read as three."""
    nd = tmp_path / "2026-09-20"
    nd.mkdir()
    pref = "Wellue_O2Ring-S_S8AW2100"
    rtc = nd / f"{pref}_20260920230000_RTCLOG.csv"
    hdr = "Phone timestamp;event;rtc_offset_s\n"
    rtc.write_text(hdr + "t;push;\nt;read;\n")
    assert si.clocks(str(nd), "O2Ring-S")["status"] == "UNKNOWN", "a read with no offset measured nothing"
    rtc.write_text(hdr + "t;push;\nt;read;\nt;read;0.4\n")
    assert si.clocks(str(nd), "O2Ring-S")["status"] == "PASS", "and a later real read still decides it"
    # the last line without a trailing newline must parse the same as one with it
    rtc.write_text(hdr + "t;read;0.4")
    assert si.clocks(str(nd), "O2Ring-S")["status"] == "PASS"


def test_CLOCKS_RTC_DECODES_A_NON_UTF8_BYTE_rather_than_dying(tmp_path):
    """`encoding="utf-8", errors="replace"` on the RTC log, asserted in process. A capture sidecar is
    device bytes; the default `errors=None` is STRICT, and a `UnicodeDecodeError` is not caught here, so
    one bad byte would take the whole night's verdict instead of one unreadable line."""
    nd = tmp_path / "2026-09-20"
    nd.mkdir()
    rtc = nd / "Wellue_O2Ring-S_S8AW2100_20260920230000_RTCLOG.csv"
    with open(rtc, "wb") as fh:
        fh.write(b"Phone timestamp;event;rtc_offset_s\nt;read;\xff\xfe\nt;read;0.4\n")
    assert si.clocks(str(nd), "O2Ring-S")["status"] == "PASS", "an undecodable byte is a skipped row"


def test_CLOCKS_RTC_DECLARES_ITS_ENCODING_on_the_call(tmp_path):
    """And the call-site assertion, so the same sidecar reads identically on a C-locale box."""
    import subprocess
    import sys

    nd = tmp_path / "2026-09-20"
    nd.mkdir()
    (nd / "Wellue_O2Ring-S_S8AW2100_20260920230000_RTCLOG.csv").write_text(
        "Phone timestamp;event;rtc_offset_s\nt;read;0.4\n"
    )
    assert si.clocks(str(nd), "O2Ring-S")["status"] == "PASS"
    src = f"import solid_night_inputs as si\nassert si.clocks({str(nd)!r}, 'O2Ring-S')['status'] == 'PASS'\n"
    r = subprocess.run(
        [sys.executable, "-X", "warn_default_encoding", "-W", "error::EncodingWarning", "-c", src],
        capture_output=True,
        text=True,
        cwd=os.path.dirname(os.path.abspath(si.__file__)),
    )
    assert r.returncode == 0, r.stderr


def test_THE_PRIMARY_STREAMS_EXTENSION_IS_NOT_EVERY_STREAMS(tmp_path):
    """`ext = spec["ext"] if stream == spec["primary"] else ".txt"` — the condition carries real weight
    on the ring, whose primary `SPO2` is a `.csv` while its waveforms are `.txt`. A mutant that makes the
    condition always true would look for `*_PPG.csv`, find nothing, and the device would read as no-wear
    or radio-down on a night it recorded perfectly."""
    nd = tmp_path / "2026-09-20"
    nd.mkdir()
    pref = "Wellue_O2Ring-S_S8AW2100_20260920230000"
    (nd / f"{pref}_SPO2.csv").write_text("x")  # the primary, a CSV
    (nd / f"{pref}_PPG.txt").write_text("x")  # a waveform, a TXT
    assert si.MODELS["O2Ring-S"]["ext"] == ".csv" and si.MODELS["O2Ring-S"]["primary"] == "SPO2"
    prim = si.stream_files(str(nd), "O2Ring-S", "SPO2")
    wave = si.stream_files(str(nd), "O2Ring-S", "PPG")
    assert [os.path.basename(p) for p in prim] == [f"{pref}_SPO2.csv"], prim
    assert [os.path.basename(p) for p in wave] == [f"{pref}_PPG.txt"], wave


# ── THE SEAM ACROSS FOLDERS (#3297 follow-on, briefs/RESIDUE.md 2026-10-05-cross-folder-continuity…) ──

_SEAM_HDR = "Phone timestamp;sensor timestamp [ns];x"


def _dual_stream(path, start, n, step_s=1.0, dev0_ns=0, dev_step_ns=None):
    """A stream carrying BOTH clocks, which is what separates a seam DELAY from a seam LOSS (#3157).

    `loss_audit.boundary_gap` reads the device counter across the boundary: a step under
    `DELAY_PERIODS * period` is late delivery, anything more is real loss. A host-only stream cannot tell
    them apart and every gap there stays a gap — the honest default, and not what this exercises."""
    dev_step_ns = int(step_s * 1e9) if dev_step_ns is None else dev_step_ns
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(_SEAM_HDR + "\n")
        for i in range(n):
            t = start + dt.timedelta(seconds=i * step_s)
            fh.write(f"{t.isoformat(timespec='milliseconds')};{dev0_ns + i * dev_step_ns};1\n")


def _seam_pair(tmp_path, *, gap_s, dev_advance_ns):
    """A cross-midnight recording in TWO folders with a planted seam, and both audits.

    The evening fragment ends at 23:50 in folder D; the morning fragment opens `gap_s` later in D+1,
    its counter advanced by `dev_advance_ns` from where the evening's left off.

    🔴 THE PREMISE CHANGED ON 2026-10-10, DELIBERATELY. This said "neither audit can see this boundary —
    each judges only among its own files — which is the whole defect", and that WAS the defect: the loss
    audit globbed ONE folder. It now enumerates the RECORDING's folder set (#3297's scope, applied to
    `loss_audit`), so the EVENING audit returned here spans both folders and sees the boundary itself, as
    an ordinary between-files gap judged by the same `loss_audit.boundary_gap` the stitcher used — so the
    delay-versus-loss discrimination is unchanged, which was the risk worth checking before relying on it.
    #3157's two-audit stitching is SUPERSEDED, NOT DELETED: `_legacy_seam_pair` below reproduces the
    pre-change shape that committed audits on disk still carry, and `seam_gap` still judges it."""
    caps = tmp_path / "captures"
    d4 = caps / "2026-09-20"
    d5 = caps / "2026-09-21"
    d4.mkdir(parents=True)
    d5.mkdir(parents=True)
    ev_start = dt.datetime(2026, 9, 20, 23, 40, 0)
    n_ev = 600  # 23:40:00 -> 23:49:59 at 1 Hz
    _dual_stream(str(d4 / "Polar_H10_0284_20260920234000_ECG.txt"), ev_start, n_ev)
    (d4 / "Polar_H10_0284_20260920234000_HR.txt").write_text(
        "Phone timestamp;HR [bpm]\n" + ev_start.isoformat() + ";62\n"
    )
    last_host = ev_start + dt.timedelta(seconds=n_ev - 1)
    last_dev = (n_ev - 1) * int(1e9)
    mo_start = last_host + dt.timedelta(seconds=gap_s)
    _dual_stream(
        str(d5 / "Polar_H10_0284_20260921000000_ECG.txt"),
        mo_start,
        600,
        dev0_ns=last_dev + dev_advance_ns,
    )
    (d5 / "Polar_H10_0284_20260921000000_HR.txt").write_text(
        "Phone timestamp;HR [bpm]\n" + mo_start.isoformat() + ";61\n"
    )
    dev = [{"name": "Polar H10 0284", "model": "H10"}]
    a4 = _la.audit_night(str(d4), dev, journal=lambda *a, **k: [], clock_events=lambda *a, **k: [])
    a5 = _la.audit_night(str(d5), dev, journal=lambda *a, **k: [], clock_events=lambda *a, **k: [])
    return a4["devices"]["Polar H10 0284"], a5["devices"]["Polar H10 0284"]


def _legacy_seam_pair(tmp_path, *, gap_s, dev_advance_ns):
    """The PRE-#3297-scope shape: two folder-scoped audits, each holding only its own folder's files.

    ⚠️ IT IS BUILT BY SPLITTING, NOT BY RUNNING, and that is the honest construction. A morning folder
    audited by today's code finds NOTHING for this device — correctly, because the 00:00 session belongs
    to the previous evening's band — so the two-audit shape cannot be produced by the current enumeration
    at all. What it CAN be produced from is the file records themselves, split by the session date in
    each name, which is exactly what an older audit wrote and what committed `LOSS-AUDIT.json` files on
    disk still hold. `seam_gap` must keep judging that input for as long as those files exist."""
    ev, mo = _seam_pair(tmp_path, gap_s=gap_s, dev_advance_ns=dev_advance_ns)
    files = [f for f in (ev.get("files") or []) if isinstance(f, dict)]
    evening = [f for f in files if "_20260920" in str(f.get("file"))]
    morning = [f for f in files if "_20260921" in str(f.get("file"))]
    assert evening and morning, (
        "the spanning audit must hold BOTH folders' files, or this fixture is reproducing nothing: "
        + str([f.get("file") for f in files])
    )
    return dict(ev, files=evening, boundary_gaps=0), dict(mo, files=morning, boundary_gaps=0)


def test_THE_AUDIT_PUBLISHES_PER_FILE_ENDPOINTS_on_both_clocks(tmp_path):
    """The additive half. These six fields are `boundary_gap`'s inputs and they existed only inside
    `stream_scan`; without them on the far side of the JSON a cross-folder seam cannot be judged at all."""
    ev, _mo = _seam_pair(tmp_path, gap_s=600.0, dev_advance_ns=int(600e9))
    f = next(x for x in ev["files"] if x.get("first") is not None)
    for k in ("first", "last", "first_dev", "last_dev", "period_ns", "cut"):
        assert k in f, f"{k} missing from the published files[] entry"
    assert f["first"] == "2026-09-20T23:40:00"
    assert f["last"] == "2026-09-20T23:49:59"
    assert f["last_dev"] > f["first_dev"] >= 0
    assert f["period_ns"] and f["period_ns"] > 0
    # ADDITIVE: the old keys are untouched, so every existing reader sees what it saw
    assert {"file", "span_min", "gaps", "delays"} <= set(f)


def test_A_PLANTED_SEAM_LOSS_IS_READ_AS_LOSS(tmp_path):
    """🔴 ACCEPTANCE 1. A ten-minute hole at the folder boundary, with the device counter advancing right
    across it — so the device really was recording elsewhere and the rows are gone. Neither folder's
    audit sees this: `loss_audit.stream_scan` says a gap BETWEEN files "is exactly the loss that made the
    night fragment", and across folders there is no single audit to notice it."""
    ev, _mo = _seam_pair(tmp_path, gap_s=600.0, dev_advance_ns=int(600e9))
    # THE PROMISE IS UNCHANGED — a planted seam loss is READ AS LOSS. What changed is WHO reads it: the
    # spanning audit, as an ordinary between-files gap, and exactly ONCE.
    assert ev["boundary_gaps"] == 1, "the audit spans the recording now, so it sees the boundary itself: " + str(
        ev.get("boundary_gaps")
    )
    boundary = [r for r in (ev.get("gaps") or []) if isinstance(r, dict) and r.get("boundary")]
    assert len(boundary) == 1, f"counted ONCE, not once per audit: {boundary}"
    assert abs(boundary[0]["s"] - 600.0) < 1.5, boundary[0]["s"]
    assert str(boundary[0]["at"]).startswith("2026-09-20T23:49:59")
    # AND NOT TWICE: the stitcher must add nothing on top of what the single audit already counted.
    total = sum(r.get("s") or 0.0 for r in (ev.get("gaps") or []) if isinstance(r, dict))
    assert abs(total - 600.0) < 1.5, f"one 600 s hole, counted once: {total}"
    # the legacy two-audit input still reads the SAME loss through the stitcher
    # its OWN tree: `_seam_pair` creates the folders, so a second build in the same tmp_path collides
    old_ev, old_mo = _legacy_seam_pair(tmp_path / "legacy", gap_s=600.0, dev_advance_ns=int(600e9))
    rows, reason = si.seam_gap(old_ev, old_mo)
    assert reason is None, reason
    assert len(rows) == 1 and rows[0]["seam"] is True, rows
    assert abs(rows[0]["s"] - 600.0) < 1.5, rows[0]["s"]


def test_A_PLANTED_SEAM_DELAY_IS_NOT_A_LOSS(tmp_path):
    """🔴 ACCEPTANCE 2, and the control that makes acceptance 1 mean something (#3157). Same ten-minute
    HOST gap, but the device counter advanced by less than one sample period — the rows were delivered
    late, not lost. A merge that only summed host gaps would book this as ten minutes of loss."""
    ev, _mo = _seam_pair(tmp_path, gap_s=600.0, dev_advance_ns=int(0.5e9))
    # THE CONTROL THAT MAKES ACCEPTANCE 1 MEAN SOMETHING (#3157), and it holds through the move: the
    # spanning audit judges its own between-files boundary with the SAME `loss_audit.boundary_gap`, so a
    # host gap whose device counter barely advanced is still a DELAY and not loss. That equivalence was
    # verified before relying on it — had the audit summed host gaps, this ten-minute delay would have
    # been booked as ten minutes of loss.
    assert ev["boundary_gaps"] == 0, f"a delay is not a loss: {ev.get('gaps')}"
    assert not [r for r in (ev.get("gaps") or []) if isinstance(r, dict) and r.get("boundary")]
    # and through the stitcher on the legacy shape
    old_ev, old_mo = _legacy_seam_pair(tmp_path / "legacy", gap_s=600.0, dev_advance_ns=int(0.5e9))
    rows, reason = si.seam_gap(old_ev, old_mo)
    assert rows == [], f"a delay is not a loss: {rows}"
    assert reason is None, "it WAS judged — the silence is a measurement, not an absence"


def test_AN_OLDER_SHAPE_AUDIT_READS_NOT_ASSESSED_never_no_gaps(tmp_path):
    """🔴 ACCEPTANCE 3, and it is not hypothetical: the box runs behind `main` until the owner deploys,
    so tonight's audit may well be the older shape. A verdict must not read "no gaps at the seam" over an
    audit that cannot say — that is absence as a value (§∅), and it would publish a clean seam for a
    night nobody examined."""
    ev, mo = _legacy_seam_pair(tmp_path, gap_s=600.0, dev_advance_ns=int(600e9))
    old_ev = dict(ev, files=[{k: f[k] for k in ("file", "span_min", "gaps", "delays")} for f in ev["files"]])
    old_mo = dict(mo, files=[{k: f[k] for k in ("file", "span_min", "gaps", "delays")} for f in mo["files"]])
    rows, reason = si.seam_gap(old_ev, old_mo)
    assert rows == []
    assert reason is not None and si.SEAM_UNASSESSED in reason
    assert "written before #3297" in reason, "and it names WHY it cannot say"
    # the new-shape pair over the same data DOES read the loss — so the fallback is the audit's age, not the data
    assert len(si.seam_gap(ev, mo)[0]) == 1


def test_A_SEAM_WITH_NO_AUDIT_ON_ONE_SIDE_IS_NOT_ASSESSED(tmp_path):
    """One folder settled and the other not yet audited is the ordinary morning state. It is not a clean
    seam and it is not a loss; it is unexamined, with its own reason."""
    ev, _mo = _seam_pair(tmp_path, gap_s=600.0, dev_advance_ns=int(600e9))
    for other, why in ((None, "no audit entry"), ({}, "audited no file"), ({"files": []}, "audited no file")):
        rows, reason = si.seam_gap(ev, other)
        assert rows == [] and reason and si.SEAM_UNASSESSED in reason, (other, reason)
        assert why in reason, reason


def test_A_FILES_ENTRY_THAT_IS_NOT_AN_OBJECT_IS_SKIPPED(tmp_path):
    """`files[]` carries `unreadable` entries too, and a hand-edited or truncated audit can put anything
    there. One junk element must not decide the seam, nor raise while judging it."""
    ev, mo = _legacy_seam_pair(tmp_path, gap_s=600.0, dev_advance_ns=int(600e9))
    assert si._scan_shape("not-an-object") is None
    assert si._scan_shape(None) is None
    noisy = dict(ev, files=["junk", None, *ev["files"]])
    rows, reason = si.seam_gap(noisy, mo)
    assert reason is None and len(rows) == 1, (rows, reason)


def test_AN_UNPARSEABLE_ENDPOINT_IS_NOT_A_TIME(tmp_path):
    """The endpoint fields are ISO strings in the JSON, and a corrupt or hand-edited audit can carry
    something that is not one. `fromisoformat` raising means the file cannot say when it started — which
    is "not assessed", never a seam judged against a parsed-anyway default (§∅)."""
    ev, mo = _legacy_seam_pair(tmp_path, gap_s=600.0, dev_advance_ns=int(600e9))
    assert si._scan_shape({"first": "not-a-date", "last": "2026-09-20T23:49:59"}) is None
    assert si._scan_shape({"first": "2026-09-20T23:40:00", "last": 12345}) is None
    broken = dict(ev, files=[dict(f, last="23:49 on the dot") for f in ev["files"]])
    rows, reason = si.seam_gap(broken, mo)
    assert rows == []
    assert reason and "publishes no per-file endpoints" in reason


def test_A_MORNING_THAT_RESUMED_INSIDE_THE_CADENCE_HAS_NO_SEAM_GAP(tmp_path):
    """`boundary_gap` returns None when the next file opens within the stream's own cadence cut — the
    recording simply continued across the folder boundary. That is a JUDGED result and reports no row,
    which is different from a seam nobody could judge: `reason` stays None, so `continuity` reads a
    measurement rather than an absence."""
    ev, mo = _legacy_seam_pair(tmp_path, gap_s=1.0, dev_advance_ns=int(1e9))
    rows, reason = si.seam_gap(ev, mo)
    assert rows == [], rows
    assert reason is None, "judged and clean — not unassessed"


def test_THE_SAME_FILENAME_IN_BOTH_FOLDERS_IS_NOT_COUNTED_TWICE(tmp_path):
    """Identity is the FILENAME, and the merge dedupes on it. A filename carries its own 14-digit session
    start so a collision should not happen — but the archive mirror and a resumed writer have both put
    the same name in two places before, and double-counting a gap would inflate the loss."""
    d4, d5 = tmp_path / "2026-10-04", tmp_path / "2026-10-05"
    d4.mkdir()
    d5.mkdir()
    row = {"at": "2026-10-04T23:00:00", "s": 12.0, "file": "same.txt"}
    (d4 / si.LOSS_AUDIT_NAME).write_text(json.dumps({"journal": "ok", "devices": {"H10": {"gaps": [row]}}}))
    (d5 / si.LOSS_AUDIT_NAME).write_text(json.dumps({"devices": {"H10": {"gaps": [dict(row)]}}}))
    merged = si._pooled_audit(str(d4))["devices"]["H10"]["gaps"]
    assert len(merged) == 1, f"one file, one row: {merged}"
    assert "folder" not in merged[0], "the kept row is the judged folder's own"


def _audit_json(path, dev, files, gaps):
    """A LOSS-AUDIT.json in the published shape, for driving `_pooled_audit` over two real folders."""
    path.write_text(json.dumps({"journal": "ok", "devices": {dev: {"files": files, "gaps": gaps}}}))


def test_THE_POOLED_AUDIT_CARRIES_THE_SEAM_ROW_INTO_THE_MERGED_GAPS(tmp_path):
    """The call site, not just the function. `seam_gap` is tested directly above; this proves
    `_pooled_audit` actually hands it BOTH audits — passing either side as None would quietly drop the
    seam from a night that has one, and the merged list would look clean."""
    d4, d5 = tmp_path / "2026-10-04", tmp_path / "2026-10-05"
    d4.mkdir()
    d5.mkdir()
    dev = "H10"
    ev_files = [
        {
            "file": "ev.txt",
            "span_min": 10.0,
            "gaps": 0,
            "delays": 0,
            "first": "2026-10-04T23:40:00",
            "last": "2026-10-04T23:49:59",
            "first_dev": 0,
            "last_dev": 599_000_000_000,
            "period_ns": 1_000_000_000,
            "cut": 5.0,
        }
    ]
    mo_files = [
        {
            "file": "mo.txt",
            "span_min": 10.0,
            "gaps": 0,
            "delays": 0,
            "first": "2026-10-05T00:00:00",
            "last": "2026-10-05T00:09:59",
            "first_dev": 1_199_000_000_000,
            "last_dev": 1_798_000_000_000,
            "period_ns": 1_000_000_000,
            "cut": 5.0,
        }
    ]
    _audit_json(d4 / si.LOSS_AUDIT_NAME, dev, ev_files, [])
    _audit_json(d5 / si.LOSS_AUDIT_NAME, dev, mo_files, [])
    bd = si._pooled_audit(str(d4))["devices"][dev]
    seams = [r for r in bd["gaps"] if r.get("seam")]
    assert len(seams) == 1, bd["gaps"]
    assert abs(seams[0]["s"] - 601.0) < 2.0, seams[0]["s"]
    assert bd["seam_unassessed"] is None, "it WAS assessed"


def test_THE_MERGED_GAPS_ARE_ORDERED_BY_TIME_THEN_BY_SIZE(tmp_path):
    """The sort key, both components. Rows arrive from two folders plus the seam, so the merged list has
    no natural order — and a reader of `gaps` takes the first row as the night's first hole. Two rows at
    the SAME stamp are what separate the size tiebreak from a constant: with `and 0.0` or a fixed `1.0`
    every row's second key is equal and the tie falls back to insertion order, which is the folder the
    row happened to come from."""
    d4, d5 = tmp_path / "2026-10-04", tmp_path / "2026-10-05"
    d4.mkdir()
    d5.mkdir()
    dev = "H10"
    same = "2026-10-04T23:00:00"
    # deliberately OUT of order on arrival, and two rows share a stamp
    ev_gaps = [{"at": "2026-10-04T23:30:00", "s": 5.0, "file": "ev2.txt"}, {"at": same, "s": 30.0, "file": "ev1.txt"}]
    mo_gaps = [{"at": same, "s": 7.0, "file": "mo1.txt"}]
    _audit_json(d4 / si.LOSS_AUDIT_NAME, dev, [], ev_gaps)
    _audit_json(d5 / si.LOSS_AUDIT_NAME, dev, [], mo_gaps)
    rows = si._pooled_audit(str(d4))["devices"][dev]["gaps"]
    assert [r["file"] for r in rows] == ["mo1.txt", "ev1.txt", "ev2.txt"], rows
    assert [r["s"] for r in rows] == [7.0, 30.0, 5.0], "same stamp orders by SIZE, smallest first"
    assert rows[0]["at"] == same and rows[-1]["at"] == "2026-10-04T23:30:00"


def test_A_GAP_ROW_WITH_NO_SIZE_SORTS_BEFORE_ONE_THAT_HAS_ONE(tmp_path):
    """`r.get("s") or 0.0` — the fallback is 0.0 so a row with no size, or a zero one, sorts first rather
    than being handed an invented magnitude. `r.get(None)` would read no size at all and collapse the
    tiebreak for every row.

    ⚠️ THE SIZE HAS TO BE SUB-SECOND for the fallback's VALUE to be observable. With a 4.0 s gap the
    sizeless row sorts first whether the fallback is 0.0 or 1.0, so the assertion holds either way and
    says nothing; 0.5 s sits between them and the order flips. Sub-second gaps are ordinary in a real
    audit, so this is the fixture being realistic rather than contrived."""
    # TWO folders, because the merge and its sort only run when there is something to merge —
    # `_pooled_audit` returns the judged folder's audit untouched when it stands alone, which is the
    # right behaviour and also means a one-folder fixture never reaches this code at all.
    d4, d5 = tmp_path / "2026-10-04", tmp_path / "2026-10-05"
    d4.mkdir()
    d5.mkdir()
    dev = "H10"
    same = "2026-10-04T23:00:00"
    _audit_json(d4 / si.LOSS_AUDIT_NAME, dev, [], [{"at": same, "s": 0.5, "file": "a.txt"}])
    _audit_json(d5 / si.LOSS_AUDIT_NAME, dev, [], [{"at": same, "file": "b.txt"}])
    rows = si._pooled_audit(str(d4))["devices"][dev]["gaps"]
    assert [r["file"] for r in rows] == ["b.txt", "a.txt"], rows
    assert "s" not in rows[0], "the sizeless row keeps its absence — no invented magnitude (§∅)"
    assert rows[1]["s"] == 0.5, "and the sub-second gap it sorts before keeps its own size"


def _ep(file, first, last, first_dev, last_dev, period_ns=1_000_000_000, cut=5.0):
    """One published `files[]` entry carrying endpoints, for driving `seam_gap` directly."""
    return {
        "file": file,
        "span_min": 10.0,
        "gaps": 0,
        "delays": 0,
        "first": first,
        "last": last,
        "first_dev": first_dev,
        "last_dev": last_dev,
        "period_ns": period_ns,
        "cut": cut,
    }


def test_AN_ENTRY_MISSING_EITHER_ENDPOINT_CANNOT_SAY(tmp_path):
    """`"first" not in entry OR "last" not in entry` — either one absent is enough. With `and`, a
    half-written entry (one key present) would be read as an endpoint pair and the seam judged against a
    `None` the code then treats as a time."""
    full = _ep("f.txt", "2026-10-04T23:40:00", "2026-10-04T23:49:59", 0, 599_000_000_000)
    assert si._scan_shape(full) is not None
    assert si._scan_shape({k: v for k, v in full.items() if k != "last"}) is None, "no `last`"
    assert si._scan_shape({k: v for k, v in full.items() if k != "first"}) is None, "no `first`"
    assert si._scan_shape({k: v for k, v in full.items() if k not in ("first", "last")}) is None


def test_AN_ENDPOINT_PUBLISHED_AS_NULL_IS_NOT_A_TIME(tmp_path):
    """`_iso` writes `null` for a file that carried neither a stamp nor a counter, so the consumer must
    read that as absence — the guard before `fromisoformat` is what keeps `None` from being parsed. The
    entry still has both KEYS, so this is a different case from the one above: present and empty."""
    sc = si._scan_shape(_ep("f.txt", None, None, None, None))
    assert sc is not None, "the keys are there, so the entry is the new shape"
    assert sc["first"] is None and sc["last"] is None, "and its endpoints stay absent"
    # a side with no usable endpoint cannot anchor the seam
    ev = {"files": [_ep("ev.txt", None, None, None, None)]}
    mo = {"files": [_ep("mo.txt", "2026-10-05T00:00:00", "2026-10-05T00:09:59", 1_199_000_000_000, 1_798_000_000_000)]}
    rows, reason = si.seam_gap(ev, mo)
    assert rows == [] and reason and si.SEAM_UNASSESSED in reason


def test_THE_SEAM_IS_ANCHORED_ON_THE_LATEST_EVENING_FILE_AND_THE_EARLIEST_MORNING_ONE(tmp_path):
    """`max(pv, key=last)` and `min(nx, key=first)` — the files are NOT in order in `files[]`, and a
    recording's own fragments overlap in name order. Picking the wrong end moves the boundary: anchoring
    on an earlier evening file would invent a gap that spans a fragment that was recording."""
    ev = {
        "files": [
            _ep("ev_late.txt", "2026-10-04T23:40:00", "2026-10-04T23:49:59", 0, 599_000_000_000),
            _ep("ev_early.txt", "2026-10-04T22:00:00", "2026-10-04T22:09:59", 0, 599_000_000_000),
        ]
    }
    mo = {
        "files": [
            _ep("mo_late.txt", "2026-10-05T03:00:00", "2026-10-05T03:09:59", 1_199_000_000_000, 1_798_000_000_000),
            _ep("mo_early.txt", "2026-10-05T00:00:00", "2026-10-05T00:09:59", 1_199_000_000_000, 1_798_000_000_000),
        ]
    }
    rows, reason = si.seam_gap(ev, mo)
    assert reason is None
    assert len(rows) == 1, rows
    # 23:49:59 -> 00:00:00 is 601 s. Anchoring on ev_early (22:09:59) or mo_late (03:00) gives a very
    # different number, which is what makes the two key functions observable at all.
    assert abs(rows[0]["s"] - 601.0) < 2.0, rows[0]["s"]
    assert rows[0]["at"].startswith("2026-10-04T23:49:59")


def test_THE_CADENCE_CUT_IS_READ_FROM_THE_AUDIT_not_assumed(tmp_path):
    """`entry.get("cut") or 0.0`. `boundary_gap` returns no gap when the next file resumed INSIDE the
    previous one's cadence, and the cut is how wide that is — a per-stream fact the audit measured. A
    fallback of 1.0, or reading no cut at all, would either invent a seam inside the cadence or swallow
    one just outside it."""
    base = dict(first="2026-10-04T23:49:59", last="2026-10-04T23:49:59")
    # a 3 s seam: inside a 5 s cut (no gap), outside a 0 s one (a gap)
    ev_wide = {"files": [_ep("ev.txt", base["first"], base["last"], 0, 0, cut=5.0)]}
    ev_zero = {"files": [_ep("ev.txt", base["first"], base["last"], 0, 0, cut=0.0)]}
    mo = {"files": [_ep("mo.txt", "2026-10-04T23:50:02", "2026-10-05T00:00:00", 10_000_000_000, 20_000_000_000)]}
    assert si.seam_gap(ev_wide, mo) == ([], None), "3 s is inside a 5 s cadence: judged, no gap"
    rows, reason = si.seam_gap(ev_zero, mo)
    assert reason is None and len(rows) == 1, (rows, reason)
    assert abs(rows[0]["s"] - 3.0) < 0.5, rows[0]["s"]
    # AND AN ENTRY WITH NO CUT FALLS BACK TO 0.0, NOT TO A MADE-UP WIDTH — which only a SUB-SECOND seam
    # can show. A 3 s gap clears both 0.0 and 1.0, so it holds under either and proves nothing; 0.5 s
    # sits between them, so a fallback of 1.0 would swallow a real seam as "inside the cadence". Same
    # shape as the sort tiebreak in this file: a fixture has to straddle the values it is distinguishing.
    ev_none = {"files": [{k: v for k, v in _ep("ev.txt", base["first"], base["last"], 0, 0).items() if k != "cut"}]}
    near = {"files": [_ep("mo.txt", "2026-10-04T23:50:00", "2026-10-05T00:00:00", 10_000_000_000, 20_000_000_000)]}
    rows_near, reason_near = si.seam_gap(ev_none, near)
    assert reason_near is None
    assert len(rows_near) == 1, f"a 0.5 s seam with no stated cut is a seam: {rows_near}"
    assert abs(rows_near[0]["s"] - 1.0) < 0.6, rows_near[0]["s"]
    assert len(si.seam_gap(ev_none, mo)[0]) == 1, "and the 3 s seam too"


# ── §3.4 `rtc` — the ring's own RTC, judged against the host that disciplines it ────────────────────
#
# Every bound these tests exercise is PRE-STATED from the mirror (620 logs, 181 nights, 2883 reads,
# measured 2026-10-04 before any night was judged) and quoted beside the constants in the module. The
# plant is 2026-10-04's own log shape; the controls are synthetic, because the mirror holds no night
# labelled bad and a reset has never happened in it.


def _rtclog(d, rows, name=RING_BASE):
    """An RTC log in the writer's own layout: `Phone timestamp;event;rtc_offset_s;battery_*`.

    `rows` is [(seconds_from_T0, event, offset_or_None)]. The ring writes ONE LOG PER CAPTURE SESSION,
    so a night can hold hundreds — `rtc_events` reads them all and this helper can be called repeatedly
    with different `name`s to build that shape."""
    out = ["Phone timestamp;event;rtc_offset_s;battery_state;battery_level;battery_raw2;battery_raw3"]
    for sec, ev, off in rows:
        t = T0 + dt.timedelta(seconds=sec)
        o = "" if off is None else f"{off:.1f}"
        out.append(f"{t.isoformat(timespec='milliseconds')};{ev};{o};;;;")
    (d / f"{name}_RTCLOG.csv").write_text("\n".join(out) + "\n")


def _rtc(d, rows, **kw):
    _rtclog(d, rows, **kw)
    return si.rtc_band(str(d), "O2Ring-S", T0, T0 + dt.timedelta(hours=8))


def test_the_RTC_BAND_is_NOT_APPLICABLE_for_a_device_that_keeps_no_RTC_LOG(tmp_path):
    """A Polar is disciplined nowhere and logs nothing, so the band was examined and the rule does not
    bind — NOT_APPLICABLE with its reason, never UNKNOWN. UNKNOWN would say "we could not tell" about a
    device that has nothing to tell."""
    out = si.rtc_band(str(tmp_path), "H10", T0, T0 + dt.timedelta(hours=8))
    assert out == {"status": "NOT_APPLICABLE", "reason": si.NO_RTC_LOG}


def test_a_RING_NIGHT_WITH_NO_RTC_LOG_is_UNKNOWN_not_inapplicable(tmp_path):
    """§∅ and the distinction the two words carry: the ring's spec NAMES an RTC log, so on a night that
    holds none the rule binds and the input is absent. Collapsing this into NOT_APPLICABLE would
    publish "does not apply" about a clock we simply failed to record."""
    out = si.rtc_band(str(tmp_path), "O2Ring-S", T0, T0 + dt.timedelta(hours=8))
    assert out["status"] == "UNKNOWN", out
    assert "never read" in out["reason"], out["reason"]


def test_THE_10_04_PLANT_a_disciplined_ring_night_PASSES_and_states_its_population(tmp_path):
    """🔴 2026-10-04's own shape: 4 pushes, 43 reads, −1.1 → −0.6 s, 0 resets, a 10 min poll. It PASSES,
    and the reason STATES what was checked and what was set aside — the population is part of the
    verdict, not a footnote (§🧾 `checked + excluded = eligible`)."""
    rows = [(0.0, "push", None)]
    for i in range(43):
        # the 10 min poll the mirror measured (p50 600.4 s), drifting −1.1 → −0.6 across the night
        rows.append((120.0 + i * 600.0, "read", -1.1 + 0.5 * i / 42))
    for k in range(1, 4):
        rows.append((k * 7000.0, "push", None))
    out = _rtc(tmp_path, rows)
    assert out["status"] == "PASS", out
    assert "read(s) checked" in out["reason"], out["reason"]
    assert "set aside within 60 s of a push" in out["reason"]
    assert "drift" in out["reason"]


def test_a_RESET_FAILS_the_band_and_names_what_it_cost(tmp_path):
    """A reset means the disciplined time was LOST, so no offset after it describes the clock we set.
    ⚠️ SYNTHETIC BY NECESSITY: the mirror holds ZERO resets in 620 logs, so this arm has never fired on
    real data. The band says so in its own comment rather than let a FAIL imply otherwise."""
    rows = [(0.0, "push", None), (120.0, "read", -0.5), (3000.0, "reset-suspect", -95.0), (3600.0, "read", -0.4)]
    out = _rtc(tmp_path, rows)
    assert out["status"] == "FAIL", out
    assert "RESET 1 time(s)" in out["reason"], out["reason"]
    assert "disciplined time was lost" in out["reason"]


def test_an_OFFSET_PAST_THE_BOUND_fails_and_the_bound_is_the_CLEAR_read_population(tmp_path):
    """The bound is 8.0 s, measured over the 2788 CLEAR reads the band actually judges (p99.9 6.1, max
    6.3) and set above all of them — so a FAIL means something the mirror has never shown. A5's
    precedent: a detector with no validated positive reports, it does not convict on a tail.

    ⚠️ 2026-08-30's worst clear read is 6.3 s and 2026-08-29's is 5.1, so an earlier 5.0 bound failed
    2 of 44 real nights. Those numbers stay VISIBLE in the PASS reason instead."""
    rows = [(0.0, "push", None), (600.0, "read", -0.5), (1200.0, "read", -9.4), (1800.0, "read", -0.6)]
    out = _rtc(tmp_path, rows)
    assert out["status"] == "FAIL", out
    assert "-9.4 s off the host" in out["reason"], out["reason"]
    assert "past the 8.0 s bound" in out["reason"]


def test_the_SAME_OFFSET_INSIDE_THE_PUSH_WINDOW_is_SET_ASIDE_not_failed(tmp_path):
    """🔴 THE MEASUREMENT THAT DEFINES THIS BAND. The identical −9.4 s read, moved to 3 s after a push,
    must NOT fail the night: binned by seconds since the last push the mirror gives 2–5 s a |offset| p50
    of 5.90 and a max of 11.9 against 0.40 and 1.9 beyond an hour, so a read there is measuring the push
    sequence — a half-applied time — and not the clock. Judging it would convict the ring for the
    daemon's own read timing, and the count set aside is stated rather than hidden."""
    rows = [(0.0, "push", None), (3.0, "read", -9.4), (600.0, "read", -0.5), (1200.0, "read", -0.6)]
    out = _rtc(tmp_path, rows)
    assert out["status"] == "PASS", out
    assert "1 set aside within 60 s of a push" in out["reason"], out["reason"]
    assert "2 read(s) checked" in out["reason"]


def test_a_SHORT_SPAN_reports_DRIFT_AS_NULL_and_says_what_it_could_not_resolve(tmp_path):
    """§∅ against a RESOLUTION rather than a coverage gap. The log records `rtc_offset_s` to 0.1 s, so
    the drift floor is `0.1 / span`: over 20 min that is 83 ppm against a 100 ppm bound, and a figure
    there would be the log's resolution rather than the crystal. The band says null AND names the floor,
    so a reader can see why — a number would be absence-as-value in reverse."""
    rows = [(0.0, "push", None), (600.0, "read", -0.5), (1800.0, "read", -0.6)]
    out = _rtc(tmp_path, rows)
    assert out["status"] == "PASS", out
    assert "drift null" in out["reason"], out["reason"]
    assert "resolves only" in out["reason"]
    assert "0.1 s resolution" in out["reason"]


def test_a_LONG_SPAN_reports_A_DRIFT_FIGURE_because_the_span_resolves_it(tmp_path):
    """The other side: over 8 h the floor is 3.5 ppm, which resolves the 100 ppm bound 28 times over, so
    the figure is the crystal and is published. The mirror's spans > 4 h measured p50 26.3 ppm."""
    rows = [(0.0, "push", None), (600.0, "read", -1.1)]
    rows += [(600.0 + i * 600.0, "read", -1.1 + 0.4 * i / 47) for i in range(1, 48)]
    out = _rtc(tmp_path, rows)
    assert out["status"] == "PASS", out
    assert "ppm over" in out["reason"], out["reason"]
    assert "null" not in out["reason"]


def test_A_READ_GAP_OVER_THE_WORN_INTERVAL_is_NAMED_in_the_coverage(tmp_path):
    """A window nobody read is reported, not glossed: the mirror's cadence is a 10 min poll (p99 606 s,
    max 761), so a stretch past `RTC_READ_GAP_MAX_S` is a window the band cannot speak for. It does not
    fail the night — the reads it HAS are still inside the bound — and saying so is the half of §∅ that
    annotates."""
    rows = [(0.0, "push", None), (600.0, "read", -0.5), (9000.0, "read", -0.6), (9600.0, "read", -0.6)]
    out = _rtc(tmp_path, rows)
    assert out["status"] == "PASS", out
    assert "longest unread stretch" in out["reason"], out["reason"]
    assert "140 min" in out["reason"], out["reason"]


def test_EVERY_SESSION_LOG_IS_READ_because_the_ring_writes_one_per_session(tmp_path):
    """2026-08-29 holds 290 RTC logs against a median night's 3 — one per capture session — so a band
    reading a single file is not reading the night. The reset below sits in the SECOND log: a reader that
    stopped at the first would pass the night."""
    _rtclog(tmp_path, [(0.0, "push", None), (600.0, "read", -0.5)], name=RING_BASE)
    _rtclog(tmp_path, [(3000.0, "reset-suspect", -95.0)], name="Wellue_O2Ring-S_S8AW2100_20260920234000")
    out = si.rtc_band(str(tmp_path), "O2Ring-S", T0, T0 + dt.timedelta(hours=8))
    assert out["status"] == "FAIL", out
    assert "RESET" in out["reason"]
    assert len(si.rtc_events(str(tmp_path), "O2Ring-S")) == 3, "both logs were read"


def test_THE_RTC_LOG_OF_A_NIGHT_THAT_STARTS_AFTER_MIDNIGHT_IS_READ_from_the_mornings_folder(tmp_path):
    """MEASURED on the capture box 2026-11-07: night 2026-11-06 began after midnight. The ring's log for
    its worn interval sat in the next day's folder, and the band read UNKNOWN over 0 reads. Two
    distractors hold a reset each: the judged folder's own morning log, which belongs to the night before,
    and a midday log in the next folder. Neither starts inside the night's band, so neither counts."""
    night, morning = tmp_path / "2026-09-20", tmp_path / "2026-09-21"
    night.mkdir()
    morning.mkdir()
    _rtclog(night, [(-18 * 3600.0, "reset-suspect", -95.0)], name="Wellue_O2Ring-S_S8AW2100_20260920050000")
    rows = [(5400.0, "push", None), (9000.0, "read", -0.4), (16200.0, "read", -0.6)]
    _rtclog(morning, rows, name="Wellue_O2Ring-S_S8AW2100_20260921003000")
    _rtclog(morning, [(14 * 3600.0, "reset-suspect", -95.0)], name="Wellue_O2Ring-S_S8AW2100_20260921130000")
    ev = si.rtc_events(str(night), "O2Ring-S")
    assert [k for _, k, _ in ev] == ["push", "read", "read"], ev
    out = si.rtc_band(str(night), "O2Ring-S", T0, T0 + dt.timedelta(hours=8))
    assert out["status"] != "FAIL" and "RESET" not in str(out["reason"]), out
    assert "0 read" not in str(out["reason"]), out


def test_A_NIGHT_WITH_NO_RTC_READ_IN_THE_WORN_INTERVAL_SAYS_SO(tmp_path):
    """ "all 0 read(s) sit within 60 s of a push" described reads that did not exist. No read is its own
    reason, and it stays UNKNOWN."""
    _rtclog(tmp_path, [(0.0, "push", None), (-3600.0, "read", -0.5)], name=RING_BASE)
    out = si.rtc_band(str(tmp_path), "O2Ring-S", T0, T0 + dt.timedelta(hours=8))
    assert out == {
        "status": "UNKNOWN",
        "reason": "no read inside the worn interval, so the RTC was never measured there",
    }


def test_RTC_EVENTS_FOR_A_DEVICE_THAT_LOGS_NONE_IS_EMPTY_not_a_crash(tmp_path):
    """`MODELS[model]["rtc"] is None` — a Polar keeps no RTC log, and asking for its events must return
    an empty list rather than globbing for a tag that does not exist. `rtc_band` short-circuits to
    NOT_APPLICABLE before reaching here, so this is the direct call: the function is exported and a
    caller may reasonably ask the question of any model."""
    assert si.MODELS["H10"]["rtc"] is None
    assert si.rtc_events(str(tmp_path), "H10") == []


def test_AN_UNOPENABLE_RTC_LOG_IS_SKIPPED_and_the_rest_are_read(tmp_path):
    """A log we cannot open records nothing, and it must not take the night's other logs with it. A
    directory where a file should be is the shape that reproduces without permissions games."""
    good = f"{RING_BASE}_RTCLOG.csv"
    (tmp_path / good).write_text("Phone timestamp;event;rtc_offset_s\n2026-09-20T23:00:01;read;0.4\n")
    (tmp_path / "Wellue_O2Ring-S_S8AW2100_20260920233000_RTCLOG.csv").mkdir()  # a dir, not a file
    ev = si.rtc_events(str(tmp_path), "O2Ring-S")
    assert len(ev) == 1 and ev[0][1] == "read", ev


def test_AN_RTC_ROW_WITH_NO_PLACEABLE_STAMP_PLACES_NO_EVENT(tmp_path):
    """An unplaceable stamp cannot be ordered against the worn interval, so the row is dropped rather
    than given a default time (§∅ — a fabricated stamp is worse than a missing row)."""
    (tmp_path / f"{RING_BASE}_RTCLOG.csv").write_text(
        "Phone timestamp;event;rtc_offset_s\nnot-a-stamp;read;0.4\n;read;0.5\n2026-09-20T23:00:01;read;0.6\n"
    )
    ev = si.rtc_events(str(tmp_path), "O2Ring-S")
    assert len(ev) == 1, ev
    assert ev[0][2] == 0.6


def test_AN_RTC_READ_WITH_NO_OFFSET_MEASURED_NOTHING(tmp_path):
    """A `read` row whose offset field will not parse measured nothing and is dropped, never defaulted
    to 0.0 — a zero offset is the claim "the RTC agreed exactly", which is the opposite of silence."""
    (tmp_path / f"{RING_BASE}_RTCLOG.csv").write_text(
        "Phone timestamp;event;rtc_offset_s\n"
        "2026-09-20T23:00:01;read;\n"
        "2026-09-20T23:00:02;read;not-a-number\n"
        "2026-09-20T23:00:03;read;0.7\n"
        "2026-09-20T23:00:04;push;\n"
    )
    ev = si.rtc_events(str(tmp_path), "O2Ring-S")
    kinds = [k for _t, k, _v in ev]
    assert kinds == ["read", "push"], ev
    assert ev[0][2] == 0.7, "only the parseable read survives"
    assert ev[1][2] is None, "a push carries no offset, and None is not 0.0"


def test_THE_RTC_BAND_WITH_NO_WORN_INTERVAL_IS_UNKNOWN(tmp_path):
    """`start is None` — with no worn interval there is no stretch of the night to judge the RTC over,
    so the band reports the absence with its own reason instead of judging every read ever logged."""
    _rtclog(tmp_path, [(1, "read", 0.4)])  # the helper takes SECONDS from T0 and a numeric offset
    out = si.rtc_band(str(tmp_path), "O2Ring-S", None, None)
    assert out["status"] == "UNKNOWN"
    assert "no worn interval" in out["reason"], out["reason"]


def test_EVERY_READ_SITTING_NEXT_TO_A_PUSH_IS_UNKNOWN_not_a_pass(tmp_path):
    """🔴 THE 2–5 s POST-PUSH ARTEFACT, which is why this branch exists. Measured over the mirror
    (620 logs, 2883 reads): binned by seconds since the last push, 0–2 s gives p50 0.80 s and 2–5 s
    gives p50 5.90 s with a max of 11.9 s, while >60 s clear of a push gives p99 1.6 s and a max of
    3.3 s over 2184 reads. So a read taken mid-push sequence reports a half-applied time and is NOT
    evidence about the clock. If every read this night sits inside the settle window the band has
    nothing clear to judge — UNKNOWN with the excluded count, never a PASS on the artefact."""
    rows = [(0, "push", None)] + [(i, "read", 5.9) for i in range(1, 5)]
    out = _rtc(tmp_path, rows)
    assert out["status"] == "UNKNOWN", out
    assert f"{si.RTC_PUSH_SETTLE_S:.0f} s" in out["reason"], out["reason"]
    assert "4 read" in out["reason"], "the excluded population is STATED, not implied"


def test_A_DRIFT_PAST_THE_CRYSTAL_BOUND_FAILS_and_quotes_the_span(tmp_path):
    """The drift FAIL arm. The bound is `RTC_DRIFT_MAX_PPM` and it is only applied when the span RESOLVES
    it — the log records `rtc_offset_s` to 0.1 s, so a ppm figure over a short span is the log's own
    resolution and not the crystal (measured: spans > 0.2 h give |ppm| p50 83.3 against a floor of
    166.7, so the median is BELOW the floor). A FAIL here must quote the span it was measured over."""
    # nine hourly reads walking 1.2 s per hour ~= 333 ppm, well past RTC_DRIFT_MAX_PPM, over a span
    # long enough to RESOLVE it against the log's own 0.1 s quantum
    # ⚠️ SYMMETRIC ABOUT ZERO, and it has to be: walking 0.5 → +10.1 s trips the 8.0 s OFFSET bound
    # first and the band never reaches the drift arm (measured — the reason read "past the 8.0 s
    # bound"). Here |offset| peaks at 3.2 s, well inside the bound, while the SPAN is 6.4 s over 8 h
    # = ~222 ppm, past RTC_DRIFT_MAX_PPM. Two bounds in one function, and a fixture must clear the
    # first to exercise the second.
    rows = [(h * 3600, "read", -3.2 + h * 0.8) for h in range(9)]
    _rtclog(tmp_path, rows)
    out = si.rtc_band(str(tmp_path), "O2Ring-S", T0, T0 + dt.timedelta(hours=9))
    assert out["status"] == "FAIL", out
    assert "ppm" in out["reason"] and "h" in out["reason"], out["reason"]


def test_THE_DRIFT_ARITHMETIC_IS_PINNED_TO_EXACT_PPM(tmp_path):
    """🔴 THE VALUES, NOT THE RENDERED TEXT. `rtc_band` only ever exposed these as `f"{ppm:+.0f}"`, so a
    test could assert the sentence and still miss an index substitution worth less than half a ppm — 28
    mutants of this arithmetic survived a suite at 100 % line coverage for that reason. Every number here
    is computed from the PRE-STATED constants (`RTC_OFFSET_QUANTUM_S` = 0.1 s, `RTC_DRIFT_MAX_PPM` = 100,
    `RTC_DRIFT_RESOLVE` = 4) and the mirror's own 600 s read cadence, not read back from the code."""
    t0 = dt.datetime(2026, 9, 20, 22, 0, 0)
    # 8 h at the mirror's 600 s cadence = 49 reads; offsets walk -3.2 → +3.2 s
    span_s = 8 * 3600.0
    clear = [(t0 + dt.timedelta(seconds=i * 600), -3.2 + i * (6.4 / 48)) for i in range(49)]
    ppm, floor_ppm, resolved = si.rtc_drift(clear, span_s)
    # ppm = (last - first) / span * 1e6 = 6.4 s / 28800 s = 222.222… ppm, EXACTLY
    assert abs(ppm - (6.4 / span_s * 1e6)) < 1e-9, ppm
    assert abs(ppm - 222.2222222222222) < 1e-9, ppm
    # floor = the log's 0.1 s quantum over the same span = 3.4722… ppm
    assert abs(floor_ppm - (0.1 / span_s * 1e6)) < 1e-9, floor_ppm
    assert abs(floor_ppm - 3.4722222222222223) < 1e-9, floor_ppm
    # resolved when floor x RESOLVE <= MAX: 3.47 x 4 = 13.9 <= 100
    assert resolved is True
    assert floor_ppm * si.RTC_DRIFT_RESOLVE <= si.RTC_DRIFT_MAX_PPM

    # THE FIRST AND LAST READ ARE THE ENDPOINTS — not the second, not the penultimate. Each index
    # substitution the gate tried moves ppm by exactly one step of the walk, 6.4/48 s over the span.
    one_step = (6.4 / 48) / span_s * 1e6
    assert abs(one_step - 4.6296296296296298) < 1e-9, one_step
    assert abs(si.rtc_drift(clear[:-1], span_s)[0] - (ppm - one_step)) < 1e-9, "dropping the LAST read"
    assert abs(si.rtc_drift(clear[1:], span_s)[0] - (ppm - one_step)) < 1e-9, "dropping the FIRST read"


def test_A_SPAN_TOO_SHORT_TO_RESOLVE_PUBLISHES_NO_DRIFT(tmp_path):
    """The floor is the point of the band's drift term: below `RTC_DRIFT_RESOLVE` x the bound the figure
    would be the log's resolution and not the crystal, so `resolved` is False and the band quotes no
    number. Measured over the mirror: spans > 0.2 h give |ppm| p50 83.3 against a floor of 166.7 — the
    median below its own floor, which is why a number there is absence-as-value in reverse."""
    t0 = dt.datetime(2026, 9, 20, 22, 0, 0)
    # the mirror's measured case: 0.2 h span → floor 0.1/720*1e6 = 138.9 ppm, x4 = 555 > 100
    span_s = 0.2 * 3600.0
    clear = [(t0, 0.4), (t0 + dt.timedelta(seconds=span_s), 0.5)]
    ppm, floor_ppm, resolved = si.rtc_drift(clear, span_s)
    assert abs(floor_ppm - 138.88888888888889) < 1e-9, floor_ppm
    assert resolved is False, "138.9 x 4 = 555.6 ppm, far past the 100 ppm bound"
    assert ppm is not None, "the figure is COMPUTED; `resolved` is what decides whether it is published"
    # and the boundary of resolvability itself: floor x RESOLVE == MAX exactly
    exact = si.RTC_OFFSET_QUANTUM_S / (si.RTC_DRIFT_MAX_PPM / si.RTC_DRIFT_RESOLVE / 1e6)
    assert (
        abs(
            si.rtc_drift([(t0, 0.0), (t0 + dt.timedelta(seconds=exact), 0.0)], exact)[1] * si.RTC_DRIFT_RESOLVE
            - si.RTC_DRIFT_MAX_PPM
        )
        < 1e-6
    )
    assert si.rtc_drift([(t0, 0.0), (t0 + dt.timedelta(seconds=exact), 0.0)], exact)[2] is True, "<= is inclusive"


def test_A_ZERO_LENGTH_SPAN_HAS_NO_DRIFT_AT_ALL(tmp_path):
    """`span_s <= 0` — one read, or every read at the same instant, divides by zero. The answer is three
    absences, never a zero drift: "the clock did not drift" is a claim and this is silence."""
    t0 = dt.datetime(2026, 9, 20, 22, 0, 0)
    assert si.rtc_drift([(t0, 0.4)], 0.0) == (None, None, False)
    assert si.rtc_drift([(t0, 0.4), (t0, 0.9)], 0.0) == (None, None, False)
    assert si.rtc_drift([], -1.0) == (None, None, False)


def test_THE_READ_WINDOW_AND_THE_PUSH_SETTLE_BOUNDS_ARE_INCLUSIVE_EXACTLY(tmp_path):
    """The two boundary tests in `rtc_band`, pinned by POPULATION COUNTS rather than by prose: a read
    exactly ON the worn interval's edge is IN (`start <= t <= end`), and a read exactly
    `RTC_PUSH_SETTLE_S` after a push is SET ASIDE (`> RTC_PUSH_SETTLE_S` is strict, so equality is not
    clear). The counts are integers and exact, so an off-by-one in either bound moves them by one."""
    settle = int(si.RTC_PUSH_SETTLE_S)
    # a push at T0, then reads at exactly +settle (NOT clear) and +settle+1 (clear); plus reads exactly
    # on the interval's start and end
    rows = [(0, "push", None), (settle, "read", 0.4), (settle + 1, "read", 0.5), (8 * 3600, "read", 0.6)]
    _rtclog(tmp_path, rows)
    out = si.rtc_band(str(tmp_path), "O2Ring-S", T0, T0 + dt.timedelta(hours=8))
    # THREE reads are inside [start, end] inclusive (the last sits exactly ON `end`), ONE of them is
    # within the settle window, so `checked` is the CLEAR population: 2 checked + 1 excluded = 3
    # eligible, which is §🧾's `checked + excluded = eligible` on this band. ⚠️ I first asserted
    # "3 read(s) checked" here — my own assumption about the wording rather than the contract; the
    # number that moves with the window bound is `eligible`, and it is `checked` + `set aside`.
    assert "2 read(s) checked" in out["reason"], out["reason"]
    assert "1 set aside" in out["reason"], out["reason"]
    # move the last read one second PAST the end and it leaves the population entirely
    _rtclog(
        tmp_path, [(0, "push", None), (settle, "read", 0.4), (settle + 1, "read", 0.5), (8 * 3600 + 1, "read", 0.6)]
    )
    out2 = si.rtc_band(str(tmp_path), "O2Ring-S", T0, T0 + dt.timedelta(hours=8))
    # two reads remain in window, one still set aside ⇒ ONE checked: the window bound moved the
    # eligible population by exactly one, which is what an off-by-one there would also do
    assert "1 read(s) checked" in out2["reason"], out2["reason"]
    assert "1 set aside" in out2["reason"], out2["reason"]


def test_THE_RTC_LOG_READER_DECLARES_ITS_ENCODING_AND_REPLACES_A_BAD_BYTE(tmp_path):
    """The RTC log is device bytes. `encoding="utf-8"` asserted on the CALL under
    `-X warn_default_encoding -W error::EncodingWarning`, so the same log reads identically on a
    C-locale box; and `errors="replace"` asserted IN PROCESS with a byte no UTF-8 decoder accepts,
    because the default is STRICT and a `UnicodeDecodeError` is not an `OSError` — it would escape this
    reader and take the night's whole verdict rather than skipping one row.

    The in-process call comes first deliberately: mutmut selects a mutant's tests from COVERAGE, and a
    subprocess is invisible to the tracer."""
    import subprocess
    import sys

    path = tmp_path / f"{RING_BASE}_RTCLOG.csv"
    with open(path, "wb") as fh:
        fh.write(b"Phone timestamp;event;rtc_offset_s\n")
        fh.write(b"2026-09-20T23:00:01;read;\xff\xfe\n")
        fh.write(b"2026-09-20T23:00:02;read;0.4\n")
    ev = si.rtc_events(str(tmp_path), "O2Ring-S")
    assert len(ev) == 1 and ev[0][2] == 0.4, ev
    src = f"import solid_night_inputs as si\nassert len(si.rtc_events({str(tmp_path)!r}, 'O2Ring-S')) == 1\n"
    r = subprocess.run(
        [sys.executable, "-X", "warn_default_encoding", "-W", "error::EncodingWarning", "-c", src],
        capture_output=True,
        text=True,
        cwd=os.path.dirname(os.path.abspath(si.__file__)),
    )
    assert r.returncode == 0, r.stderr


def test_A_SHORT_RTC_ROW_IS_SKIPPED_BEFORE_ITS_OFFSET_IS_READ(tmp_path):
    """`len(c) < 3 OR c[1] not in (...)` — OR, not AND. A two-field row naming a real event
    (`stamp;read`) has no offset column at all: with `and` the guard passes and `c[2]` raises
    IndexError, taking the night's verdict with it. The writer truncates a row on a torn write, so this
    is a real shape and not a hypothetical."""
    (tmp_path / f"{RING_BASE}_RTCLOG.csv").write_text(
        "Phone timestamp;event;rtc_offset_s\n"
        "2026-09-20T23:00:01;read\n"  # TWO fields, and the event IS valid
        "2026-09-20T23:00:02;read;0.4\n"
    )
    ev = si.rtc_events(str(tmp_path), "O2Ring-S")
    assert len(ev) == 1 and ev[0][2] == 0.4, ev


def test_RTC_EVENTS_ARE_ORDERED_BY_TIME_and_ties_keep_their_file_order(tmp_path):
    """`key=lambda r: r[0]` — by TIME, and the key matters on a tie. Without it Python compares the whole
    tuple, so two events at the same instant order by their EVENT NAME instead of by the order the ring
    wrote them (`push` before `read` alphabetically, whatever the log says). The ring pushes and reads
    within the same second routinely, and `rtc_band` reads the push/read sequence to decide which reads
    sit inside the settle window — so a reordered tie changes which reads are set aside."""
    (tmp_path / f"{RING_BASE}_RTCLOG.csv").write_text(
        "Phone timestamp;event;rtc_offset_s\n"
        "2026-09-20T23:00:05;read;0.4\n"  # LATER, written first
        "2026-09-20T23:00:01;reset-suspect;-95.0\n"
        "2026-09-20T23:00:01;push;\n"  # a tie with the reset, and `push` > `reset` alphabetically
    )
    ev = si.rtc_events(str(tmp_path), "O2Ring-S")
    assert [k for _t, k, _v in ev] == ["reset-suspect", "push", "read"], ev
    assert ev[0][0] == ev[1][0], "the first two really are a tie"


def test_SCORE_DEVICES_HANDS_THE_RTC_BAND_THE_WORN_INTERVAL(tmp_path):
    """The call site, not just the band. `rtc_band(night_dir, model, start, end)` — BOTH ends. With
    `start` replaced by None the band reports "no worn interval" and the night's `rtc` term goes UNKNOWN
    on a night whose RTC was in fact read; with `end` replaced by None the window comparison
    `start <= t <= end` compares a datetime against None and raises, taking the whole night's verdict.
    So this asserts the band ANSWERED from the interval rather than about its absence."""
    night = tmp_path / "2026-09-20"
    night.mkdir()
    _ecg(night)
    _seams(night)
    _runs(night, "ECG")
    _runs(night, "ACC")
    ring = {"name": "Wellue O2Ring-S", "model": "O2Ring-S"}
    # A HEADER IS NOT A STREAM: `worn_interval` takes its start from the primary's own first readable
    # ROW stamp, so a header-only file gives "the primary stream carries no readable row stamp" and the
    # band answers about an absence instead of judging the reads. `_spo2` writes the rows and the
    # acquisition evidence the ring's writer lays beside them.
    spo2 = f"{RING_BASE}_SPO2.csv"
    _spo2(night, 600)
    # THE RING NEEDS ITS OWN AUDIT ENTRY, written inline rather than by widening `_audit` — that helper
    # hardcodes the H10 and a dozen other tests depend on its exact shape. Without a wear end for the
    # ring, `worn_interval` has nothing to hand `rtc_band` and the band correctly answers "no worn
    # interval" — which would make this test pass for the wrong reason.
    (night / "LOSS-AUDIT.json").write_text(
        json.dumps(
            {
                "journal": "read",
                "clock_events": [],
                "devices": {
                    H10["name"]: {
                        "file": f"{BASE}_ECG.txt",
                        "gaps": [],
                        "wear": {
                            "available": True,
                            "worn_end": {"at": "2026-09-20T23:03:00", "reason": "doff", "file": f"{BASE}_ECG.txt"},
                        },
                    },
                    ring["name"]: {
                        "file": spo2,
                        "gaps": [],
                        "wear": {
                            "available": True,
                            "worn_end": {"at": "2026-09-21T06:00:00", "reason": "doff", "file": spo2},
                        },
                    },
                },
            }
        )
    )
    _rtclog(night, [(i * 600, "read", 0.4 + 0.02 * i) for i in range(1, 10)])
    band = si.score_devices(str(night), [H10, ring])[ring["name"]]["bands"]["rtc"]
    assert "no worn interval" not in (band["reason"] or ""), band
    assert band["status"] in ("PASS", "FAIL", "UNKNOWN"), band
    assert "read(s)" in (band["reason"] or ""), "the band judged the reads it was handed"


def test_THE_SPAN_IS_RENDERED_IN_HOURS_at_a_boundary_that_shows_the_divisor(tmp_path):
    """`span_s / 3600` — the divisor is seconds-per-hour, and the rendering is `.1f`. ⚠️ A SPAN CHOSEN AT
    A ROUNDING BOUNDARY IS WHAT MAKES THE DIVISOR OBSERVABLE: at 8.00 h both 3600 and 3601 render
    "8.0 h" and the assertion proves nothing. 8.05 h = 28,980 s renders "8.1 h" under /3600 and "8.0 h"
    under /3601, because 28980/3601 = 8.0478. Same lesson as the sub-second gap in the seam tests —
    a fixture must straddle the values it distinguishes, not merely exceed them."""
    span_s = 8.05 * 3600  # 28,980 s
    rows = [(0, "read", -3.2), (span_s, "read", 3.2)]  # 6.4 s over 8.05 h ≈ 221 ppm, past the bound
    _rtclog(tmp_path, rows)
    out = si.rtc_band(str(tmp_path), "O2Ring-S", T0, T0 + dt.timedelta(seconds=span_s))
    assert out["status"] == "FAIL", out
    assert "8.1 h" in out["reason"], out["reason"]
    assert "8.0 h" not in out["reason"], "at /3601 it would render 8.0 — the divisor must be 3600"


def test_A_READ_GAP_EXACTLY_AT_THE_BOUND_IS_NOT_A_GAP(tmp_path):
    """`worst_gap > RTC_READ_GAP_MAX_S` is STRICT, so a stretch exactly at the bound is still covered.
    The bound is 900 s against a measured 600 s poll cadence (p95 601.0 s, p99 606.4 s), so 900 s is
    already half again the worst routine gap — a run exactly there is the longest acceptable silence,
    not the first unacceptable one."""
    gap = int(si.RTC_READ_GAP_MAX_S)
    rows = [(0, "read", 0.4), (gap, "read", 0.5), (2 * gap, "read", 0.6)]
    _rtclog(tmp_path, rows)
    out = si.rtc_band(str(tmp_path), "O2Ring-S", T0, T0 + dt.timedelta(seconds=2 * gap))
    assert out["status"] == "PASS", out
    # "read throughout" IS the discriminator: with `>=` a stretch exactly at the bound would be flagged
    # and this sentence would name a longest-unread-stretch instead. I first asserted that phrasing —
    # a guess at the wording rather than the behaviour, and the band was right.
    assert "read throughout" in out["reason"], out["reason"]
    assert "longest unread stretch" not in out["reason"]
    # and one second past it is a gap
    _rtclog(tmp_path, [(0, "read", 0.4), (gap + 1, "read", 0.5), (2 * gap + 2, "read", 0.6)])
    out2 = si.rtc_band(str(tmp_path), "O2Ring-S", T0, T0 + dt.timedelta(seconds=2 * gap + 2))
    # ⚠️ STILL A PASS, and that is the band's design rather than a leak: a read gap is reduced COVERAGE,
    # which ANNOTATES (CLAUDE.md §∅ — "a DISCONTINUITY refuses; reduced COVERAGE annotates"). The bound
    # decides the SENTENCE, not the status, so the kill is the wording. I asserted UNKNOWN here first,
    # which was my assumption about severity, not the rule.
    assert out2["status"] == "PASS", out2
    assert "longest unread stretch 15 min" in out2["reason"], out2["reason"]
    assert "read throughout" not in out2["reason"]


def test_THE_OFFSET_AND_DRIFT_BOUNDS_ARE_STRICT_at_exactly_the_bound(tmp_path):
    """Both `>` comparisons, exercised AT the bound. A read exactly at `RTC_OFFSET_MAX_S` passes and one
    a hair past it fails; likewise a drift exactly at `RTC_DRIFT_MAX_PPM`. The bounds were pre-stated
    from the mirror — 8.0 s sits above everything observed clear of a push (p99 1.6 s, max 3.3 s over
    2184 reads) and A5's precedent is that a bound sits above the observed maximum, so a value AT it is
    the last acceptable one rather than the first refused."""
    span = 8 * 3600.0
    # |offset| exactly 8.0 s — the last acceptable read
    _rtclog(tmp_path, [(0, "read", 8.0), (span, "read", 8.0)])
    at_bound = si.rtc_band(str(tmp_path), "O2Ring-S", T0, T0 + dt.timedelta(seconds=span))
    assert at_bound["status"] == "PASS", at_bound
    _rtclog(tmp_path, [(0, "read", 8.1), (span, "read", 8.1)])
    past = si.rtc_band(str(tmp_path), "O2Ring-S", T0, T0 + dt.timedelta(seconds=span))
    assert past["status"] == "FAIL" and "8.0 s bound" in past["reason"], past

    # DRIFT EXACTLY AT 100 ppm, and the span is chosen so the float lands EXACTLY on the bound:
    # 1.0 s of walk over 10,000 s is 100.0 ppm with no representation error. ⚠️ My first attempt used
    # 8 h and 2.88 s of walk, which computes to 99.99999999999999 — under the bound either way, so `>`
    # and `>=` agreed and the mutant survived. A boundary test needs a value that IS the boundary in
    # floating point, not one that should be.
    span10 = 10000.0
    _rtclog(tmp_path, [(0, "read", -0.5), (span10, "read", 0.5)])
    at_drift = si.rtc_band(str(tmp_path), "O2Ring-S", T0, T0 + dt.timedelta(seconds=span10))
    assert at_drift["status"] == "PASS", at_drift  # 100.0 is not > 100.0
    _rtclog(tmp_path, [(0, "read", -0.6), (span10, "read", 0.6)])
    past_drift = si.rtc_band(str(tmp_path), "O2Ring-S", T0, T0 + dt.timedelta(seconds=span10))
    assert past_drift["status"] == "FAIL" and "ppm bound" in past_drift["reason"], past_drift


def test_THE_UNRESOLVED_SENTENCE_RENDERS_ITS_SPAN_IN_HOURS(tmp_path):
    """The other `span_s / 3600`, on the drift-is-null branch. Same boundary trick: a span of 0.25 h
    renders "0.2 h" under /3600 (0.2500 → banker-free `.1f` gives 0.2) and would read differently under
    a changed divisor, while `* 3600` renders an absurd figure. The sentence has to carry the span
    because the whole claim is "this span cannot resolve the bound" — a reader must see which span."""
    span = 0.25 * 3600  # 900 s → floor 111.1 ppm, x4 = 444 > 100, so UNRESOLVED
    _rtclog(tmp_path, [(0, "read", 0.4), (span, "read", 0.5)])
    out = si.rtc_band(str(tmp_path), "O2Ring-S", T0, T0 + dt.timedelta(seconds=span))
    assert out["status"] == "PASS", out
    assert "drift null" in out["reason"], out["reason"]
    assert "0.2 h span resolves only" in out["reason"], out["reason"]
    assert "900.0 h" not in out["reason"] and "810000.0 h" not in out["reason"]


def test_A_ONE_SECOND_SPAN_STILL_HAS_A_DRIFT_FIGURE(tmp_path):
    """`span_s <= 0`, not `<= 1`. A one-second span is a real span: the figure it yields is enormous and
    its floor is enormous too, so `resolved` is False and nothing is published — but that is the FLOOR
    refusing, which states a reason, not the guard silently returning three absences. The distinction
    matters because `(None, None, False)` reads as "no span at all"."""
    t0 = dt.datetime(2026, 9, 20, 22, 0, 0)
    ppm, floor_ppm, resolved = si.rtc_drift([(t0, 0.4), (t0 + dt.timedelta(seconds=1), 0.5)], 1.0)
    assert ppm is not None and abs(ppm - 100000.0) < 1e-6, ppm
    assert floor_ppm is not None and abs(floor_ppm - 100000.0) < 1e-6, floor_ppm
    assert resolved is False, "its own floor is 100,000 ppm — the record cannot resolve the bound"
    # and zero really is the guard
    assert si.rtc_drift([(t0, 0.4)], 0.0) == (None, None, False)


def test_ONE_UNOPENABLE_LOG_DOES_NOT_STOP_THE_REST(tmp_path):
    """`continue`, not `break`. The ring writes ONE LOG PER CAPTURE SESSION and a night can hold
    hundreds, so abandoning the scan at the first unreadable file would drop every log after it — and
    the logs are read in sorted name order, which is session order, so the ones lost would be the LATER
    half of the night. The unopenable one must be alphabetically FIRST for the difference to show."""
    (tmp_path / "Wellue_O2Ring-S_S8AW2100_20260920220000_RTCLOG.csv").mkdir()  # sorts FIRST, unopenable
    _rtclog(tmp_path, [(0, "read", 0.4)], name="Wellue_O2Ring-S_S8AW2100_20260920230000")
    _rtclog(tmp_path, [(600, "read", 0.5)], name="Wellue_O2Ring-S_S8AW2100_20260920234000")
    ev = si.rtc_events(str(tmp_path), "O2Ring-S")
    assert len(ev) == 2, f"both readable logs AFTER the bad one were read: {ev}"
    assert [v for _t, _k, v in ev] == [0.4, 0.5], ev


def test_BOTH_HOUR_RENDERINGS_CARRY_THE_DIVISOR(tmp_path):
    """The two remaining `span_s / 3600` sites — the resolved-drift sentence and the drift-null one.
    ⚠️ BOTH SPANS ARE CHOSEN SO /3600 AND /3601 RENDER DIFFERENTLY AT `.1f`, which most spans do not:
    8.00 h renders "8.0" either way, and 2.05 h renders "2.0" either way because 2.05 is slightly under
    in binary. Searched rather than guessed — 4,860 s renders 1.4 h against 1.3 h and resolves its
    bound; 3,780 s renders 1.1 h against 1.0 h and does not."""
    # 1 · RESOLVED: 4,860 s, floor 20.6 ppm x 4 = 82 <= 100, so a drift figure IS published
    _rtclog(tmp_path, [(0, "read", 0.4), (4860, "read", 0.5)])
    resolved = si.rtc_band(str(tmp_path), "O2Ring-S", T0, T0 + dt.timedelta(seconds=4860))
    assert resolved["status"] == "PASS", resolved
    assert "1.4 h" in resolved["reason"], resolved["reason"]
    assert "1.3 h" not in resolved["reason"], "at /3601 it would render 1.3"

    # 2 · UNRESOLVED: 3,780 s, floor 26.5 ppm x 4 = 105.8 > 100, so the null sentence renders instead
    _rtclog(tmp_path, [(0, "read", 0.4), (3780, "read", 0.5)])
    unresolved = si.rtc_band(str(tmp_path), "O2Ring-S", T0, T0 + dt.timedelta(seconds=3780))
    assert "drift null" in unresolved["reason"], unresolved["reason"]
    assert "1.1 h span resolves only" in unresolved["reason"], unresolved["reason"]
    assert "1.0 h span" not in unresolved["reason"], "at /3601 it would render 1.0"


# ── the drift never crosses a push (board 15662) ─────────────────────────────────────────────────────


def test_RTC_SEGMENTS_CUT_ONLY_AT_A_PUSH_STRICTLY_BETWEEN_TWO_READS():
    """A push sets the clock, so it starts a new run. A push AT a read, or outside the reads, cuts nothing."""
    a, b, c = (T0 + dt.timedelta(seconds=x) for x in (0, 600, 1200))
    ra, rb, rc = (a, 0.1), (b, 0.2), (c, 0.3)
    assert si.rtc_segments([], [b]) == []
    assert si.rtc_segments([ra, rb, rc], []) == [[ra, rb, rc]]
    assert si.rtc_segments([ra, rb, rc], [b + dt.timedelta(seconds=1)]) == [[ra, rb], [rc]]
    assert si.rtc_segments([ra, rb, rc], [a + dt.timedelta(seconds=1)]) == [[ra], [rb, rc]]
    assert si.rtc_segments([ra, rb, rc], [b]) == [[ra, rb, rc]], "a push AT a read is not between two"
    assert si.rtc_segments([ra, rb, rc], [c]) == [[ra, rb, rc]], "a push AT the later read is not between"
    edge = [a - dt.timedelta(seconds=1), c + dt.timedelta(seconds=1)]
    assert si.rtc_segments([ra, rb, rc], edge) == [[ra, rb, rc]]


def test_THE_2026_12_13_SHAPE_JUDGES_THE_RUN_AFTER_THE_PUSH_NOT_THE_PUSH(tmp_path):
    """Board 15662, night 2026-12-13: the first clear read was -4.5 s, a push followed 22 min later, and
    the last read was -1.0 s at 5.73 h. First-minus-last read +170 ppm and FAILED the night. After the
    push the reads ran -0.6 to -1.0 s over 5.3 h, about -21 ppm."""
    end = 20629
    _rtclog(
        tmp_path,
        [(0, "read", -4.5), (1333, "push", None), (1453, "read", -0.6), (10000, "read", -0.8), (end, "read", -1.0)],
    )
    out = si.rtc_band(str(tmp_path), "O2Ring-S", T0, T0 + dt.timedelta(seconds=end))
    assert out["status"] == "PASS", out
    assert "drift -21 ppm over 5.3 h, the longest of 2 push-free run(s)" in out["reason"], out["reason"]


def test_THE_LONGEST_RUN_IS_JUDGED_WHEREVER_IT_SITS(tmp_path):
    """Here the long run comes FIRST: 5 h at +28 ppm, then a push and a 0.7 h run the quantum cannot
    resolve. Taking the last run, or the shortest, would publish null; across the push it reads +10."""
    _rtclog(
        tmp_path,
        [(0, "read", 0.0), (18000, "read", 0.5), (18200, "push", None), (18400, "read", 0.1), (21000, "read", 0.2)],
    )
    out = si.rtc_band(str(tmp_path), "O2Ring-S", T0, T0 + dt.timedelta(seconds=21000))
    assert out["status"] == "PASS", out
    assert "drift +28 ppm over 5.0 h, the longest of 2 push-free run(s)" in out["reason"], out["reason"]


def test_A_DRIFT_PAST_THE_BOUND_INSIDE_ONE_RUN_STILL_FAILS(tmp_path):
    """The cut moves where the drift is read, not the bound: 2.0 s over 4 h with no push is +139 ppm."""
    _rtclog(tmp_path, [(0, "read", -1.0), (14400, "read", 1.0)])
    out = si.rtc_band(str(tmp_path), "O2Ring-S", T0, T0 + dt.timedelta(seconds=14400))
    assert out["status"] == "FAIL", out
    assert "+139 ppm over 4.0 h, the longest of 1 push-free run(s)" in out["reason"], out["reason"]


# ── the worn interval delivered in TWO files (SOLID-NIGHT inputs; "the recording defines the night", #3297)


BASE2 = "Polar_H10_02849638_20260920231700"


def _two_fragment_night(d, *, boundary_cause=si.DECLARED_PAUSE):
    """A worn interval held in TWO files with a 12-minute break — the shape of 2026-10-05's ring.

    Measured that night: the P1 stop at 20:23 split the ring's set into `…201856` (20:18–20:23) and
    `…203501` (20:35–04:24). ONE recording by the session rule (12 min is far under `_SESSION_GAP_SEC`),
    two files — and `continuity()` read `audit_dev["file"]`, the loss audit's LARGEST FRAGMENT, requiring
    that one file to span the whole interval. Neither does, so the band returned UNKNOWN and the night was
    unjudgeable on the ring while `loss_audit` had already read both.

    The break is a gap row here, not a hole in the evidence: the audit publishes "the gaps BETWEEN
    fragments (`boundary: true`)", so it flows through §3.4's rules like any gap found inside one file."""
    _ecg(d, seconds=300, name=BASE)  # 23:00:00 → 23:05:00
    _ecg(d, seconds=3600, name=BASE2, t0=T0 + dt.timedelta(minutes=17))  # 23:17:00 → 00:17:00
    for nm in (BASE, BASE2):
        _seams(d, name=nm)
        _runs(d, "ECG", name=nm)
        _runs(d, "ACC", name=nm)
    worn_end = "2026-09-21T00:16:00"
    dev = {
        "file": f"{BASE2}_ECG.txt",  # the LARGEST fragment — what the old rule judged over
        "files": [
            {"file": f"{BASE}_ECG.txt", "span_min": 5.0, "gaps": 0, "delays": 0},
            {"file": f"{BASE2}_ECG.txt", "span_min": 60.0, "gaps": 0, "delays": 0},
        ],
        "gaps": [{"at": "2026-09-20T23:05:00", "s": 720.0, "cause": boundary_cause, "boundary": True}],
        "wear": {
            "available": True,
            "worn_end": {"at": worn_end, "reason": "doff", "file": f"{BASE2}_ECG.txt"},
        },
    }
    (d / "LOSS-AUDIT.json").write_text(json.dumps({"journal": "read", "devices": {H10["name"]: dev}}))
    return _bands(d)[H10["name"]]["bands"]["continuity"]


def test_a_worn_interval_in_TWO_FILES_is_JUDGED_with_the_split_annotated(tmp_path):
    """🔴 RED ON MAIN: UNKNOWN, "the loss audit examined `…231700_ECG.txt`, which does not cover the worn
    interval". Here the band decides over the AUDITED SET and the 12-minute split is annotated.

    A dropout inside one recording is a discontinuity to ANNOTATE, not a reason to refuse the night —
    §∅'s own split: a clock seam refuses, reduced coverage annotates."""
    out = _two_fragment_night(tmp_path)
    assert out["status"] == "PASS", out
    assert "explained discontinuity" in out["reason"] and "720 s" in out["reason"], out


def test_the_SPLIT_still_goes_through_the_rules_rather_than_around_them(tmp_path):
    """The annotation is not an exemption. Re-shape the same break as UNATTRIBUTED and the band FAILS on
    §3.4's bar — 720 s is over `UNATTRIBUTED_MAX_S`. If widening the coverage rule had also softened the
    gap rules, this would come back PASS."""
    out = _two_fragment_night(tmp_path, boundary_cause=si.UNATTRIBUTED)
    assert out["status"] == "FAIL" and "unattributed" in out["reason"], out


def test_an_interval_reaching_PAST_the_outermost_fragment_is_still_UNKNOWN(tmp_path):
    """∅ The control for the widening: a genuinely uncovered interval must still refuse. Only the hole
    BETWEEN fragments is covered by the gap rows; data that was never recorded is not."""
    d = tmp_path / "past"
    d.mkdir()
    _ecg(d, seconds=300, name=BASE)
    _ecg(d, seconds=600, name=BASE2, t0=T0 + dt.timedelta(minutes=17))
    for nm in (BASE, BASE2):
        _seams(d, name=nm)
        _runs(d, "ECG", name=nm)
        _runs(d, "ACC", name=nm)
    dev = {
        "file": f"{BASE2}_ECG.txt",
        "files": [
            {"file": f"{BASE}_ECG.txt", "span_min": 5.0, "gaps": 0, "delays": 0},
            {"file": f"{BASE2}_ECG.txt", "span_min": 10.0, "gaps": 0, "delays": 0},
        ],
        "gaps": [],
        # worn well past the last row of either fragment
        "wear": {
            "available": True,
            "worn_end": {"at": "2026-09-21T06:00:00", "reason": "doff", "file": f"{BASE2}_ECG.txt"},
        },
    }
    (d / "LOSS-AUDIT.json").write_text(json.dumps({"journal": "read", "devices": {H10["name"]: dev}}))
    out = _bands(d)[H10["name"]]["bands"]["continuity"]
    assert out["status"] == "UNKNOWN" and "does not cover the worn interval" in out["reason"], out


def test_an_UNREADABLE_audited_fragment_refuses_because_its_POSITION_is_unknown(tmp_path):
    """∅ The refusal the coverage floor caught me not testing. Widening the rule to a SET adds a way for
    the set to be incomplete: the loss audit records a fragment it could not open as
    `{"file": …, "reason": "unreadable: …"}` — with no span, so nobody can say where it sat.

    It may well have covered part of the worn interval, so the union of the readable spans is not a
    coverage claim about the interval; it is a coverage claim about the fragments that opened. That is
    UNKNOWN, not PASS — and NOT the same as the hole BETWEEN two readable fragments, which the gap rows
    do account for. I added this branch and shipped it untested until `--cov-fail-under=100` named line
    632, which is the floor doing precisely its job."""
    d = tmp_path / "unreadable"
    d.mkdir()
    _ecg(d, seconds=300, name=BASE)
    _ecg(d, seconds=3600, name=BASE2, t0=T0 + dt.timedelta(minutes=17))
    for nm in (BASE, BASE2):
        _seams(d, name=nm)
        _runs(d, "ECG", name=nm)
        _runs(d, "ACC", name=nm)
    dev = {
        "file": f"{BASE2}_ECG.txt",
        "files": [
            {"file": f"{BASE}_ECG.txt", "span_min": 5.0, "gaps": 0, "delays": 0},
            {"file": f"{BASE2}_ECG.txt", "span_min": 60.0, "gaps": 0, "delays": 0},
            {"file": "Polar_H10_02849638_20260920233000_ECG.txt", "reason": "unreadable: OSError(5)"},
        ],
        "gaps": [],
        "wear": {
            "available": True,
            "worn_end": {"at": "2026-09-21T00:16:00", "reason": "doff", "file": f"{BASE2}_ECG.txt"},
        },
    }
    (d / "LOSS-AUDIT.json").write_text(json.dumps({"journal": "read", "devices": {H10["name"]: dev}}))
    out = _bands(d)[H10["name"]]["bands"]["continuity"]
    assert out["status"] == "UNKNOWN", out
    assert "could not read 1 audited fragment(s)" in out["reason"], out
    assert "20260920233000" in out["reason"], ("the unreadable fragment must be NAMED", out)
    assert "position in the worn interval is unknown" in out["reason"], out


def _set_night(d, files, *, worn_end="2026-09-21T00:16:00", gaps=()):
    """A night whose audit publishes an arbitrary `files` population — for the set rule's own edges."""
    _ecg(d, seconds=300, name=BASE)
    _ecg(d, seconds=3600, name=BASE2, t0=T0 + dt.timedelta(minutes=17))
    for nm in (BASE, BASE2):
        _seams(d, name=nm)
        _runs(d, "ECG", name=nm)
        _runs(d, "ACC", name=nm)
    dev = {
        "file": f"{BASE2}_ECG.txt",
        "files": list(files),
        "gaps": [{"at": a, "s": s, "cause": c} for a, s, c in gaps],
        "wear": {"available": True, "worn_end": {"at": worn_end, "reason": "doff", "file": f"{BASE2}_ECG.txt"}},
    }
    (d / "LOSS-AUDIT.json").write_text(json.dumps({"journal": "read", "devices": {H10["name"]: dev}}))
    return _bands(d)[H10["name"]]["bands"]["continuity"]


def test_an_EMPTY_files_list_falls_back_to_the_named_fragment():
    """`not isinstance(entries, list) or not entries` → `and`, named by CI. An audit that publishes
    `files: []` is not an audit that published a population: with `or` the rule falls back to the one
    fragment the record still names, with `and` it carries on over an empty list and can conclude nothing.

    A pure-function test, because the fallback is about the RECORD's shape, not the night's files."""
    import tempfile

    with tempfile.TemporaryDirectory() as td:
        d = _pathlib.Path(td)
        out = _set_night(d, [])
        # the fallback judged over `file` — the same answer a pre-`files` ledger gets
        assert out["status"] in {"PASS", "FAIL", "UNKNOWN"}, out
        assert "fragments" not in (out.get("reason") or ""), ("an empty list must not read as a set", out)


def test_the_UNREADABLE_list_is_TRUNCATED_at_three_and_the_count_is_exact(tmp_path):
    """`unreadable[:3]` → `[:4]`, named by CI. Four unreadable fragments: the count says 4 and the names
    list exactly THREE. A truncation whose bound nobody asserts is a bound nobody chose."""
    out = _set_night(
        tmp_path,
        [{"file": f"frag{i}.txt", "reason": "unreadable: OSError(5)"} for i in range(4)],
    )
    assert out["status"] == "UNKNOWN", out
    assert "could not read 4 audited fragment(s)" in out["reason"], out
    # ⚠️ NOT `reason.count("frag")` — my first attempt, which counted 4 because the word "fragment(s)"
    # in the message contains "frag" too. The bound is asserted on the NAMES themselves: the first three
    # appear, the fourth does not.
    for nm in ("frag0.txt", "frag1.txt", "frag2.txt"):
        assert nm in out["reason"], (nm, out["reason"])
    assert "frag3.txt" not in out["reason"], "the list is truncated at three: %r" % out["reason"]


def test_a_fragment_whose_span_START_is_unparseable_is_not_counted_as_found(tmp_path):
    """A fragment whose rows carry no parseable stamp must not join the union — `first_last` returns
    `(None, None)` for it and the set must judge over what it could actually place.

    ⚠️ THIS DOES NOT KILL THE MUTANT I WROTE IT FOR, and the docstring says so rather than implying
    otherwise. CI named `v[0] is not None and v[1] is not None` → `v[1] … and v[1] …`; I planted it and
    this test still passed, because `(None, set)` is UNREACHABLE: `first_last` assigns `first` on the same
    iteration as `last`, so the two conjuncts always agree. The redundant conjunct is now gone from the
    source, so the mutant no longer exists to kill. What remains worth pinning is the `(None, None)`
    case below — a fragment that placed nowhere is not part of the covered union."""
    d = tmp_path / "nostart"
    d.mkdir()
    _ecg(d, seconds=300, name=BASE)
    # a second "fragment" with no parseable stamps at all
    (d / f"{BASE2}_ECG.txt").write_text("Phone timestamp;sensor timestamp [ns];timestamp [ms];ecg [uV]\n;;;\n")
    for nm in (BASE, BASE2):
        _seams(d, name=nm)
        _runs(d, "ECG", name=nm)
        _runs(d, "ACC", name=nm)
    dev = {
        "file": f"{BASE}_ECG.txt",
        "files": [
            {"file": f"{BASE}_ECG.txt", "span_min": 5.0, "gaps": 0, "delays": 0},
            {"file": f"{BASE2}_ECG.txt", "span_min": 0.0, "gaps": 0, "delays": 0},
        ],
        "gaps": [],
        "wear": {
            "available": True,
            "worn_end": {"at": "2026-09-21T00:16:00", "reason": "doff", "file": f"{BASE}_ECG.txt"},
        },
    }
    (d / "LOSS-AUDIT.json").write_text(json.dumps({"journal": "read", "devices": {H10["name"]: dev}}))
    out = _bands(d)[H10["name"]]["bands"]["continuity"]
    assert out["status"] == "UNKNOWN" and "does not cover the worn interval" in out["reason"], out


def test_a_TWO_FRAGMENT_set_that_covers_nothing_NAMES_the_set_not_one_file(tmp_path):
    """The surviving half of the message conditional: with two names the refusal must say `2 fragments`,
    with one it must say the single-fragment sentence verbatim. Both directions, one test."""
    many = _set_night(
        tmp_path,
        [
            {"file": "other_a_ECG.txt", "span_min": 1.0, "gaps": 0, "delays": 0},
            {"file": "other_b_ECG.txt", "span_min": 1.0, "gaps": 0, "delays": 0},
        ],
    )
    assert many["status"] == "UNKNOWN" and "2 fragments" in many["reason"], many
    one = _cont(tmp_path / "solo" if (tmp_path / "solo").mkdir() is None else tmp_path, file="some_other_night_ECG.txt")
    assert one["reason"] == (
        "the loss audit examined `some_other_night_ECG.txt`, which does not cover the worn interval"
    ), one


def test_the_SET_message_names_THREE_fragments_and_counts_ALL_of_them(tmp_path):
    """`names[:3]` → `[:4]` inside `_subj`, named by CI on `a510a213`. The same truncation-bound class as
    the `unreadable[:3]` test above, on the OTHER list — and the two-fragment test cannot see it, because
    with two names both slices give the same string. Four fragments separate them.

    The count and the sample are asserted apart on purpose: the COUNT must be all of them (a reader sizing
    the problem), the SAMPLE must be bounded (a reason line that stays readable). A bound nobody asserts
    is a bound nobody chose — stated twice now, because the gate found it twice."""
    out = _set_night(
        tmp_path,
        [{"file": f"other_{i}_ECG.txt", "span_min": 1.0, "gaps": 0, "delays": 0} for i in range(4)],
    )
    assert out["status"] == "UNKNOWN", out
    assert "4 fragments" in out["reason"], ("the count is all four", out["reason"])
    for i in (0, 1, 2):
        assert f"other_{i}_ECG.txt" in out["reason"], (i, out["reason"])
    assert "other_3_ECG.txt" not in out["reason"], "the sample is truncated at three: %r" % out["reason"]


def test_the_SEAM_SOURCE_names_WHO_judged_the_boundary(tmp_path):
    """🔴 THE §∅ HALF OF THIS CHANGE, and the defect it fixes was live on every cross-folder night. With
    the audit spanning the recording, `seam_gap` was handed one real audit and one empty side, answered
    "one side audited no file for this device", and the judge stored that as `seam_unassessed` —
    publishing "the seam was not assessed" about a seam that HAD been assessed, by the spanning audit,
    and counted once.

    An absent seam row now carries its reason instead of being read ambiguously:
      · `single-audit` — one audit covered both sides; the boundary is already in `gaps`.
      · `stitched` — two audits, seam judged across them (#3157's path, superseded but reachable).
      · `unassessed` — nobody could judge it. Still reachable, and still the honest answer there."""
    import loss_audit as la

    caps = tmp_path / "captures"
    d9, d10 = caps / "2026-10-09", caps / "2026-10-10"
    d9.mkdir(parents=True)
    d10.mkdir(parents=True)
    # the ring opens the night in D; the H10 starts after midnight and lands in D+1 — ONE recording.
    # `_dual_stream` (this file's own helper, not `test_loss_audit._stream`) because the H10 side needs
    # BOTH clocks for `boundary_gap` to tell a delay from a loss.
    (d9 / "Wellue_O2Ring-S_ABC_20261009212546_SPO2.csv").write_text(
        "Time,Oxygen Level,Pulse Rate,Motion\n21:25:46 09/10/2026,96,58,0\n23:00:00 09/10/2026,95,57,0\n"
    )
    _dual_stream(str(d10 / "Polar_H10_0284_20261010015024_ECG.txt"), dt.datetime(2026, 10, 10, 1, 50, 24), 600)
    dev = [{"name": "Polar H10 0284", "model": "H10"}]
    for d in (d9, d10):
        la.write_night(str(d), dev, journal=lambda *a, **k: [], clock_events=lambda *a, **k: [])
    pooled = si._pooled_audit(str(d9))
    entry = (pooled or {}).get("devices", {}).get("Polar H10 0284") or {}
    assert entry.get("seam_source") == "single-audit", (
        "one audit spanned the recording, so the boundary needed no stitching — and the record must say "
        "which, never leave an absent seam row to be guessed at: " + str(entry.get("seam_source"))
    )
    assert entry.get("seam_unassessed") is None, "a seam that WAS assessed must not be published as unassessed: " + str(
        entry.get("seam_unassessed")
    )


def test_audit_spans_judges_only_what_a_FILENAME_can_tell_it():
    """`_audit_spans` decides `seam_source`, so its own edges are worth pinning directly — it is pure and
    its two guards are not reachable from `_pooled_audit` (a non-date folder returns before the merge).

    ⚠️ A NON-OBJECT `files` ENTRY IS SKIPPED, NOT TRUSTED: a committed audit can hold one (that is the
    exact defect `test_A_FILES_ENTRY_THAT_IS_NOT_AN_OBJECT_IS_SKIPPED` covers one layer up), and reading
    `.get` on it would crash the judge on a night whose audit is merely old.

    ⚠️ AND A FILE WHOSE NAME CARRIES NO STAMP CANNOT MOVE THE ANSWER. `writers.file_stamp` returns None
    for it, and `None` means "this name says nothing about which session it belongs to" — not "the same
    date as the folder". Treating it as same-date would be absence read as a value."""
    import datetime as _d

    d9 = _d.date(2026, 10, 9)
    # no judged date ⇒ nothing to compare against, so it cannot claim a span
    assert si._audit_spans({"files": [{"file": "Polar_H10_0284_20261010015024_ECG.txt"}]}, None) is False
    # a next-day session ⇒ one audit reached across the boundary
    assert si._audit_spans({"files": [{"file": "Polar_H10_0284_20261010015024_ECG.txt"}]}, d9) is True
    # this folder's own session only ⇒ no span
    assert si._audit_spans({"files": [{"file": "Polar_H10_0284_20261009220000_ECG.txt"}]}, d9) is False
    # a non-object entry is skipped and must not hide the real one beside it
    assert si._audit_spans({"files": ["not-an-object", {"file": "Polar_H10_0284_20261010015024_ECG.txt"}]}, d9) is True
    assert si._audit_spans({"files": ["not-an-object"]}, d9) is False
    # a stampless name says nothing — and a missing `files` key is not a span either
    assert si._audit_spans({"files": [{"file": "notes.txt"}]}, d9) is False
    assert si._audit_spans({}, d9) is False


def test_SEAM_SOURCE_names_all_THREE_outcomes_not_just_the_new_one(tmp_path, monkeypatch):
    """🔴 THREE MUTANTS LIVED ON THE ONE LINE `seam_source` IS DECIDED ON, because the test I wrote for
    it asserted only the `single-audit` case. `(spanned) or True` forces single-audit, `(why) and False`
    forces stitched, and `(why) or True` forces unassessed — and a fixture that only ever produces
    single-audit agrees with all three.

    The branch is only worth having if each outcome is reachable AND distinguishable, so each is
    asserted here against the same helper, varying only what the audits look like."""
    import solid_night_inputs as si

    other = {"devices": {"H10": {"files": [{"file": "Polar_H10_0284_20261010013000_ECG.txt"}], "gaps": []}}}
    nxt = os.path.join(str(tmp_path), "captures", "2026-10-10")

    # ① SINGLE-AUDIT — the judged folder's own audit already spans the next day
    b1 = {"devices": {"H10": {"files": [{"file": "Polar_H10_0284_20261010013000_ECG.txt"}], "gaps": []}}}
    si._adopt_later_wear(b1, other, nxt, os.path.join(str(tmp_path), "captures", "2026-10-09"))
    assert b1["devices"]["H10"]["seam_source"] == "single-audit"
    assert b1["devices"]["H10"]["seam_unassessed"] is None

    # ② UNASSESSED — two audits, and `seam_gap` cannot judge the seam (no per-file endpoints here)
    b2 = {"devices": {"H10": {"files": [{"file": "Polar_H10_0284_20261009220000_ECG.txt"}], "gaps": []}}}
    si._adopt_later_wear(b2, other, nxt, os.path.join(str(tmp_path), "captures", "2026-10-09"))
    assert b2["devices"]["H10"]["seam_source"] == "unassessed", b2["devices"]["H10"]
    assert b2["devices"]["H10"]["seam_unassessed"], "an unassessed seam must carry its reason"

    # ③ STITCHED — two audits and the seam IS judged, so no reason is recorded
    monkeypatch.setattr(si, "seam_gap", lambda prev, nxt_: ([], None))
    b3 = {"devices": {"H10": {"files": [{"file": "Polar_H10_0284_20261009220000_ECG.txt"}], "gaps": []}}}
    si._adopt_later_wear(b3, other, nxt, os.path.join(str(tmp_path), "captures", "2026-10-09"))
    assert b3["devices"]["H10"]["seam_source"] == "stitched", b3["devices"]["H10"]
    assert b3["devices"]["H10"]["seam_unassessed"] is None
    # the three are distinct, which is the whole point of the field
    assert (
        len(
            {
                b1["devices"]["H10"]["seam_source"],
                b2["devices"]["H10"]["seam_source"],
                b3["devices"]["H10"]["seam_source"],
            }
        )
        == 3
    )


def test_THE_MORNING_AUDIT_LENDS_ONLY_THIS_NIGHTS_FILES_never_the_next_nights_doff(tmp_path):
    """🔴 Measured on vigil 2026-10-12. Folder D+1 holds night D's post-midnight tail AND night D+1's own
    evening, and its audit is rewritten when night D+1 settles — after which its `worn_end` is D+1's doff.
    Re-judging 2026-10-05 then adopted 2026-10-07 05:03 from the 10-06 audit; the band clipped it to 10:00
    and the H10 and the Verity, both doffed at 04:20, read 51.7 % complete and FAILED.

    Shape of the real audits: the morning folder's ends name an in-band tail file (session 10-05 22:17,
    ends 04:20) and the next night's file (session 10-06 21:20, ends 10-07 05:04). Only the first is this
    night's; the gap row and file record of the second must not cross either."""
    d5 = tmp_path / "2026-10-05"
    d6 = tmp_path / "2026-10-06"
    d5.mkdir()
    d6.mkdir()
    dev = "Polar H10 SYNTH"
    tail = "Polar_H10_SYNTH_20261005221717_ECG.txt"
    nxt = "Polar_H10_SYNTH_20261006212015_ECG.txt"
    own_end = {
        "file": tail,
        "usable": True,
        "end_at": "2026-10-06T04:22:07",
        "worn_end_at": "2026-10-06T04:20:30",
        "reason": "doff",
    }
    next_end = {
        "file": nxt,
        "usable": True,
        "end_at": "2026-10-07T05:04:10",
        "worn_end_at": "2026-10-07T05:04:00",
        "reason": "doff",
    }
    (d5 / si.LOSS_AUDIT_NAME).write_text(
        json.dumps(
            {
                "journal": "ok",
                "devices": {
                    dev: {
                        "wear": {
                            "available": True,
                            "worn_end": {"at": "2026-10-05T23:59:00", "reason": "doff", "file": tail},
                        }
                    }
                },
            }
        )
    )
    (d6 / si.LOSS_AUDIT_NAME).write_text(
        json.dumps(
            {
                "journal": "ok",
                "devices": {
                    dev: {
                        "wear": {
                            "available": True,
                            "ends": [own_end, next_end],
                            "worn_end": {"at": "2026-10-07T05:04:00", "reason": "doff", "file": nxt},
                        },
                        "gaps": [
                            {"at": "2026-10-06T02:00:00", "s": 7.0, "file": tail},
                            {"at": "2026-10-06T23:00:00", "s": 99.0, "file": nxt},
                        ],
                        "files": [{"file": tail}, {"file": nxt}],
                    }
                },
            }
        )
    )
    pooled = si._pooled_audit(str(d5))["devices"][dev]
    assert pooled["wear"]["worn_end"] == {"at": "2026-10-06T04:20:30", "reason": "doff", "file": tail}, (
        "the recording's end is its own tail's doff, not the next night's"
    )
    assert pooled["wear"]["ends"] == [own_end], "the next night's end does not cross"
    assert pooled["wear_from"] == "2026-10-06", "a later in-band end is still adopted from the morning"
    assert [r["file"] for r in pooled["gaps"]] == [tail], "nor does the next night's gap row"

    # CONTROL: a morning audit with ONLY the next night's file lends nothing — the judged end stands
    (d6 / si.LOSS_AUDIT_NAME).write_text(
        json.dumps(
            {
                "devices": {
                    dev: {
                        "wear": {
                            "available": True,
                            "ends": [next_end],
                            "worn_end": {"at": "2026-10-07T05:04:00", "reason": "doff", "file": nxt},
                        }
                    }
                }
            }
        )
    )
    pooled = si._pooled_audit(str(d5))["devices"][dev]
    assert pooled["wear"]["worn_end"]["at"] == "2026-10-05T23:59:00" and "wear_from" not in pooled


def test_A_FILELESS_BOUNDARY_ROW_INTO_THE_NEXT_NIGHT_DOES_NOT_CROSS(tmp_path):
    """🔴 Measured on vigil 2026-10-12: the 10-10 audit carries a `boundary: true` row with no `file`,
    from night 10-09's doff at 07:38 to night 10-10's evening file — 47 226 s, starting exactly at 10-09's
    worn end. Re-judged, 10-09 counted that 13 h gap "inside the worn interval" and FAILED. A boundary row
    is kept only when the gap ENDS in the judged band; one between two fragments of this night stays."""
    d9 = tmp_path / "2026-10-09"
    d10 = tmp_path / "2026-10-10"
    d9.mkdir()
    d10.mkdir()
    dev = "Polar Sense SYNTH"
    (d9 / si.LOSS_AUDIT_NAME).write_text(json.dumps({"journal": "ok", "devices": {dev: {}}}))
    inside = {"at": "2026-10-10T02:00:00", "s": 600.0, "cause": "unattributed", "file": None, "boundary": True}
    into_next = {"at": "2026-10-10T07:38:27", "s": 47226.0, "cause": "unattributed", "file": None, "boundary": True}
    unreadable = {"at": None, "s": None, "file": None, "boundary": True}
    (d10 / si.LOSS_AUDIT_NAME).write_text(json.dumps({"devices": {dev: {"gaps": [inside, into_next, unreadable]}}}))
    gaps = si._pooled_audit(str(d9))["devices"][dev]["gaps"]
    kept = [(g["at"], g["s"]) for g in gaps]
    assert ("2026-10-10T07:38:27", 47226.0) not in kept, "the gap into the next night is not this night's"
    assert ("2026-10-10T02:00:00", 600.0) in kept, "CONTROL: a break between this night's fragments stays"
    assert (None, None) in kept, "a row it cannot place is left for continuity to judge, not dropped"


def test_THE_BAND_VIEW_cuts_files_and_named_gaps_and_keeps_the_rest_of_wear():
    """`_band_view` field by field — the pooled-audit tests reach it only through `_adopt_later_wear`,
    which reads `wear` and `gaps`, so three of its cuts had no observer (the diff-scoped mutation gate on
    #3477). A next-night `files` entry and a next-night gap row naming its file are dropped; a re-derived
    `wear` keeps every field it did not re-derive."""
    band = si.band_of("2026-10-09")
    mine = "Polar_H10_SYNTH01_20261010015024_ECG.txt"
    next_night = "Polar_H10_SYNTH01_20261010204501_ECG.txt"
    dev = {
        "files": [{"file": mine}, {"file": next_night}],
        "gaps": [
            {"at": "2026-10-10T03:00:00", "s": 60.0, "file": mine},
            {"at": "2026-10-10T22:00:00", "s": 60.0, "file": next_night},
        ],
        "wear": {
            "worn_end": {"at": "2026-10-11T05:03:00", "reason": "doff", "file": next_night},
            "ends": [
                {
                    "usable": True,
                    "end_at": "2026-10-10T04:20:00",
                    "worn_end_at": "2026-10-10T04:20:00",
                    "reason": "doff",
                    "file": mine,
                },
            ],
            "basis": "SYNTH-KEPT",
        },
    }
    out = si._band_view(dev, band)
    assert out["files"] == [{"file": mine}], out["files"]
    assert [g["file"] for g in out["gaps"]] == [mine], out["gaps"]
    assert out["wear"]["worn_end"]["file"] == mine, out["wear"]
    assert out["wear"]["basis"] == "SYNTH-KEPT", "a re-derived wear keeps the fields it did not re-derive"


def test_ENDS_IN_BAND_decides_only_fileless_readable_rows():
    """`_ends_in_band`'s guard, one input per disjunct. A row that names a file is `keep`'s to decide and
    passes here even when it ends past the band; a non-object row passes; no band passes; only a file-less
    row with a readable `at`/`s` is judged by where it ends."""
    band = si.band_of("2026-10-09")
    past = {"at": "2026-10-10T07:38:27", "s": 47226.0}
    assert si._ends_in_band("not a row", band) is True
    assert si._ends_in_band(dict(past, file="Polar_H10_SYNTH01_20261010015024_RR.txt"), band) is True
    assert si._ends_in_band(dict(past, file=None), None) is True
    assert si._ends_in_band(dict(past, file=None), band) is False, "CONTROL: the rule still bites"
    # the band is half-open, [18:00, 10:00): a gap ending EXACTLY at 10:00 leads into the next band
    edge = si._band_civil(band[1] - 60).isoformat()  # the civil stamp, not the reader's rendering
    assert si._ends_in_band({"at": edge, "s": 60.0, "file": None}, band) is False
    assert si._ends_in_band({"at": edge, "s": 59.0, "file": None}, band) is True


# ── §1 CO-WEAR: the scored interval begins when a hole becomes checkable ────────────────────────────
#
# SOLID-NIGHT-COWEAR-AND-PROBE-2026-10-13 §1, on the owner's words: *holes only matter if you cant
# compute together with other devices*. Before the second device joins, a gap in the first device's
# stream can be cross-checked against nothing, and an evening of strap-on-strap-off probing is exactly
# what lies there — the night of 2026-10-05 FAILED on six ring gaps totalling 1830 s, every one of them
# before the H10 and the Verity began recording at 22:17.
VERITY = {"name": "Polar Verity Sense 0C301E3F", "model": "VeritySense"}
VERITY_BASE = "Polar_VeritySense_0C301E3F_20260920230000"


def _ppg(d, *, t0, seconds=600, name=VERITY_BASE):
    """A Verity `_PPG.txt` whose FIRST ROW is `t0` — the only property co-wear start reads."""
    rows = ["Phone timestamp;sensor timestamp [ns];channel 0"]
    for i in range(0, int(seconds) + 1, 10):
        rows.append(f"{(t0 + dt.timedelta(seconds=i)).isoformat(timespec='milliseconds')};{i};100")
    (d / f"{name}_PPG.txt").write_text("\n".join(rows) + "\n")


def _two_dev_audit(d, *, verity_gaps=(), verity_end, h10_end="2026-09-20T23:12:00"):
    """A loss audit naming BOTH devices, so each has a worn interval and its own gap rows."""
    (d / "LOSS-AUDIT.json").write_text(
        json.dumps(
            {
                "journal": "read",
                "clock_events": [],
                "devices": {
                    VERITY["name"]: {
                        "file": f"{VERITY_BASE}_PPG.txt",
                        "gaps": [{"at": a, "s": s, "cause": c} for a, s, c in verity_gaps],
                        "wear": {
                            "available": True,
                            "worn_end": {"at": verity_end, "reason": "doff", "file": f"{VERITY_BASE}_PPG.txt"},
                        },
                    },
                    H10["name"]: {
                        "file": f"{BASE}_ECG.txt",
                        "gaps": [],
                        "wear": {
                            "available": True,
                            "worn_end": {"at": h10_end, "reason": "doff", "file": f"{BASE}_ECG.txt"},
                        },
                    },
                },
            }
        )
    )


def test_cowear_start_is_the_LATEST_first_row_and_names_the_device_that_set_it():
    got, note = si.cowear_start(
        {"ring": T0, "h10": T0 + dt.timedelta(minutes=77), "verity": T0 + dt.timedelta(hours=1)}
    )
    assert got == T0 + dt.timedelta(minutes=77)
    assert "co-wear from 00:17:00" in note and "h10" in note and "3 recording device(s)" in note


def test_one_recorded_device_is_single_device_and_no_cowear_start():
    """There is no together. The night is judged exactly as it was before this rule existed."""
    assert si.cowear_start({"ring": T0}) == (None, si.SINGLE_DEVICE)
    assert si.cowear_start({}) == (None, si.SINGLE_DEVICE)
    assert si.cowear_start(None) == (None, si.SINGLE_DEVICE)


def test_a_device_that_never_recorded_does_not_move_cowear_start():
    """§∅: an absent first row is `None`, not a stamp of zero and not a stamp of now. A device that
    captured nothing is already its own outcome (§3.2) and must not pull co-wear to the end of time."""
    assert si.cowear_start({"ring": T0, "h10": None}) == (None, si.SINGLE_DEVICE)
    got, note = si.cowear_start({"ring": T0, "h10": None, "verity": T0 + dt.timedelta(minutes=5)})
    assert got == T0 + dt.timedelta(minutes=5) and "2 recording device(s)" in note


def test_pre_cowear_is_None_when_there_is_no_unscored_window():
    """One device, co-wear at the first row, co-wear BEFORE it — three shapes of nothing to report."""
    assert si.pre_cowear({"gaps": []}, None, T0) is None
    assert si.pre_cowear({"gaps": []}, T0, None) is None
    assert si.pre_cowear({"gaps": []}, T0, T0) is None
    assert si.pre_cowear({"gaps": []}, T0, T0 - dt.timedelta(seconds=1)) is None


def test_pre_cowear_counts_the_gaps_in_the_window_and_names_its_edges():
    rows = [
        ("2026-09-20T23:00:30", 667.0, "unattributed"),  # inside
        ("2026-09-20T23:20:00", 24.0, "link-drop"),  # inside
        ("2026-09-20T23:30:00", 263.0, "unattributed"),  # ON the co-wear edge: NOT scored, NOT pre
        ("2026-09-20T23:40:00", 163.0, "unattributed"),  # after co-wear: the scored interval's own
    ]
    out = si.pre_cowear(
        {"gaps": [{"at": a, "s": s, "cause": c} for a, s, c in rows]},
        T0,
        T0 + dt.timedelta(minutes=30),
    )
    assert out == {
        "gaps": 2,
        "seconds": 691.0,
        "reason": None,
        "from": "2026-09-20T23:00:00",
        "to": "2026-09-20T23:30:00",
    }
    # The half-open window is the point: the gap AT the co-wear edge belongs to the scored interval,
    # which `continuity` judges — counting it in both places would double-report one gap.


def test_pre_cowear_reports_an_unexamined_window_as_null_counts_never_as_zero():
    """🔴 §∅. An audit with no per-gap rows did not examine the window, and a `0` there would read as
    *there were no gaps before co-wear* — the exact claim the audit cannot make."""
    for dev in (None, {}, {"gaps": None}, {"gaps": "n/a"}):
        out = si.pre_cowear(dev, T0, T0 + dt.timedelta(minutes=30))
        assert out["gaps"] is None and out["seconds"] is None
        assert "no per-gap times" in out["reason"]
        assert out["from"] == "2026-09-20T23:00:00" and out["to"] == "2026-09-20T23:30:00"


def test_a_single_device_night_says_single_device_and_cuts_nothing(tmp_path):
    """The CONTROL for this whole rule: one device, and every figure is what it was before §1."""
    _good_h10(tmp_path)
    out = _bands(tmp_path)[H10["name"]]
    assert out["cowear"] == si.SINGLE_DEVICE
    assert out["pre_cowear"] is None
    assert out["bands"]["continuity"]["status"] == "PASS"


def test_the_scored_interval_starts_at_cowear_and_the_earlier_gaps_are_REPORTED_not_judged(tmp_path):
    """THE 2026-10-05 SHAPE. The Verity records from 23:00 and takes six gaps totalling 1830 s while it
    is the only device on the box; the H10 joins at 23:10. Co-wear start moves the Verity's scored
    interval to 23:10, so `continuity` no longer sees those six gaps — and `pre_cowear` states them, in
    full, beside the verdict. Reduced coverage ANNOTATES (§∅, owner 2026-09-17)."""
    _good_h10(tmp_path)  # H10's ECG starts at 23:00:00 …
    _ecg(tmp_path, seconds=120, t0=T0 + dt.timedelta(minutes=10))  # … rewritten to start at 23:10
    _ppg(tmp_path, t0=T0, seconds=900)
    early = [
        ("2026-09-20T23:00:30", 667.0, "unattributed"),
        ("2026-09-20T23:01:40", 24.0, "unattributed"),
        ("2026-09-20T23:02:10", 263.0, "unattributed"),
        ("2026-09-20T23:03:20", 213.0, "unattributed"),
        ("2026-09-20T23:04:00", 163.0, "unattributed"),
        ("2026-09-20T23:05:00", 500.0, "unattributed"),
    ]
    _two_dev_audit(tmp_path, verity_gaps=early, verity_end="2026-09-20T23:15:00")
    out = _bands(tmp_path, devices=(H10, VERITY))

    v = out[VERITY["name"]]
    assert v["cowear"] == out[H10["name"]]["cowear"], "one co-wear start for the night, not one per device"
    assert "co-wear from 23:10:00" in v["cowear"]
    assert v["pre_cowear"] == {
        "gaps": 6,
        "seconds": 1830.0,
        "reason": None,
        "from": "2026-09-20T23:00:00",
        "to": "2026-09-20T23:10:00",
    }
    # The six gaps are OUT of the band that decides the night: 1830 s of unattributed loss failed
    # continuity before this rule, and the scored interval no longer contains them.
    assert v["bands"]["continuity"]["status"] == "PASS", v["bands"]["continuity"]["reason"]

    # The LATE joiner is untouched — co-wear moves a start FORWARD only, never back onto rows it has.
    h = out[H10["name"]]
    assert h["pre_cowear"] is None


def test_a_device_whose_worn_interval_ENDS_before_cowear_examines_nothing_and_says_so(tmp_path):
    """🔴 The empty interval must not read as a pass. A Verity doffed at 23:05 was never worn together
    with the H10 that joined at 23:10, so both interval bands are UNKNOWN with the reason — and
    `pre_cowear` still reports the whole stretch, because that is where its gaps are."""
    _good_h10(tmp_path)
    _ecg(tmp_path, seconds=120, t0=T0 + dt.timedelta(minutes=10))
    _ppg(tmp_path, t0=T0, seconds=300)
    _two_dev_audit(
        tmp_path,
        verity_gaps=[("2026-09-20T23:01:00", 60.0, "unattributed")],
        verity_end="2026-09-20T23:05:00",
    )
    v = _bands(tmp_path, devices=(H10, VERITY))[VERITY["name"]]
    assert v["bands"]["continuity"]["status"] == "UNKNOWN"
    assert v["bands"]["completeness"]["status"] == "UNKNOWN"
    assert v["bands"]["continuity"]["reason"] == si.NO_COWEAR_OVERLAP
    # BOTH bands name it. A completeness UNKNOWN with no reason is an operator reading a refusal with
    # no way to tell it from a measurement that failed.
    assert v["bands"]["completeness"]["reason"] == si.NO_COWEAR_OVERLAP
    assert v["pre_cowear"]["gaps"] == 1 and v["pre_cowear"]["seconds"] == 60.0
    # AND THE EDGE: a doff at exactly the co-wear start examines a ZERO-LENGTH interval, which is
    # nothing, not a clean night. `>=` is the rule, and the band must not pass a window of no width.
    e = tmp_path / "edge"
    e.mkdir()
    _good_h10(e)
    _ecg(e, seconds=120, t0=T0 + dt.timedelta(minutes=10))
    _ppg(e, t0=T0, seconds=900)
    _two_dev_audit(
        e,
        verity_gaps=[("2026-09-20T23:01:00", 60.0, "unattributed")],
        verity_end="2026-09-20T23:10:00",
    )
    edge = _bands(e, devices=(H10, VERITY))[VERITY["name"]]
    assert edge["bands"]["continuity"]["reason"] == si.NO_COWEAR_OVERLAP
    assert edge["bands"]["completeness"]["reason"] == si.NO_COWEAR_OVERLAP


def test_a_refused_device_carries_no_cowear_fields_and_still_refuses(tmp_path):
    """A model with no stream map never reaches an interval, so there is nothing for §1 to say about
    it. The key's ABSENCE is the contract `solid_night.DEVICE_EXTRAS` forwards against."""
    _good_h10(tmp_path)
    out = _bands(tmp_path, devices=(H10, {"name": "mystery", "model": "NOPE"}))
    assert out["mystery"] == {"bands": {"presence": out["mystery"]["bands"]["presence"]}}
    assert out["mystery"]["bands"]["presence"]["status"] == "UNKNOWN"
    assert "cowear" not in out["mystery"] and "pre_cowear" not in out["mystery"]


# ── §2 the probe declaration, as the judge asks for it ──────────────────────────────────────────────


def test_probe_declaration_reads_the_pooled_audit_and_the_marker(tmp_path):
    """`probe_declaration` is the judge's ONE question. It must see both halves: the journal records
    the audit wrote beside the night, and the operator's marker in the folder."""
    assert si.probe_declaration(str(tmp_path)) is None
    (tmp_path / "PROBE-NIGHT.json").write_text(json.dumps({"on": True, "at": "2026-09-20T21:00:00", "by": "monitor"}))
    got = si.probe_declaration(str(tmp_path))
    assert got["on"] is True and got["source"] == "monitor"
    (tmp_path / "LOSS-AUDIT.json").write_text(
        json.dumps({"devices": {}, "probe_armed": [{"at": "2026-09-20T18:36:15", "line": "heap probe: ARMED"}]})
    )
    got = si.probe_declaration(str(tmp_path))
    assert got["source"] == "journal", "a toggle cannot un-declare a probe the daemon armed"
    assert got["at"] == "2026-09-20T18:36:15"


# ── §3 the daemon's own restart, excluded and annotated (owner ruling 2026-10-13) ───────────────────


def test_a_DAEMON_RESTART_inside_the_worn_interval_PASSES_and_the_band_SAYS_SO(tmp_path):
    """🔴 OWNER RULING 2026-10-13: a gap whose cause is `daemon:restart` never fails the night. The box
    chose to restart and the journal names the choice, so the discontinuity is declared, not a
    regression — and the band publishes the count and the seconds, because a pass over a hole nobody
    can see afterwards is the half of §∅ that annotates."""
    out = _cont(tmp_path, gaps=[("2026-09-20T23:01:00", 104.0, "daemon:restart")])
    assert out["status"] == "PASS", out
    assert out["reason"] == (
        "excluded discontinuity: 1 daemon restart(s), 104 s (daemon:restart) inside the worn interval "
        "— the box chose to restart, so the band excludes it"
    ), out["reason"]


def test_a_RESTART_cannot_SOFTEN_a_REGRESSION_or_an_UNATTRIBUTED_BURST_beside_it(tmp_path):
    """The exclusion sits BELOW every deciding rule, exactly where the declared pause sits. A night that
    carries a restart AND a real defect fails on the defect, and the annotation never appears."""
    hard = _cont(
        tmp_path,
        gaps=[
            ("2026-09-20T23:01:00", 104.0, "daemon:restart"),
            ("2026-09-20T23:01:30", 9.0, "daemon:clock re-sync"),
        ],
    )
    assert hard["status"] == "FAIL" and "daemon:clock re-sync" in hard["reason"]
    assert "excluded discontinuity" not in hard["reason"]
    d = tmp_path / "burst"
    d.mkdir()
    # Five unattributed gaps still FAIL beside a restart: the exclusion takes the restart OUT of the
    # population, it does not raise the bar for what is left.
    burst = _cont(
        d,
        gaps=[("2026-09-20T23:01:00", 104.0, "daemon:restart")]
        # inside the 23:00-23:03 worn interval, five of them, 100 s in all
        + [(f"2026-09-20T23:0{i // 2}:{10 + 30 * (i % 2)}", 20.0, "unattributed") for i in range(5)],
    )
    assert burst["status"] == "FAIL" and "5 unattributed gap(s)" in burst["reason"]


def test_a_RESTART_AND_A_DECLARED_PAUSE_both_annotate_one_PASS_in_order(tmp_path):
    """Two annotations, one band. The restart clause comes first and the pause sentence is unchanged —
    three tests pin that wording, so joining the clauses must not reword either."""
    out = _cont(
        tmp_path,
        gaps=[
            ("2026-09-20T23:01:00", 104.0, si.DECLARED_PAUSE),
            ("2026-09-20T23:02:00", 51.0, "daemon:restart"),
        ],
    )
    assert out["status"] == "PASS", out
    assert out["reason"] == (
        "excluded discontinuity: 1 daemon restart(s), 51 s (daemon:restart) inside the worn interval "
        "— the box chose to restart, so the band excludes it"
        "; explained discontinuity: 1 declared pause(s), 104 s (daemon:pull paused live) inside the "
        "worn interval — counted toward the LOSS bar, not a band failure"
    ), out["reason"]


def test_a_RESTART_OUTSIDE_the_worn_interval_annotates_NOTHING(tmp_path):
    """The population is the gaps that START inside the scored interval, for the annotation exactly as
    for the decision. A bare PASS carries no reason at all."""
    assert _cont(tmp_path, gaps=[("2026-09-20T23:10:00", 900.0, "daemon:restart")]) == {
        "status": "PASS",
        "reason": None,
    }


def test_restart_gaps_counts_what_the_band_excluded_and_names_the_interval():
    """THE 2026-09-27 SHAPE, the mirror's one night with restart-attributed gaps: the Sense lost 104 s
    and the H10 51 s at 22:38:12, and both bands FAILed on it before this rule. The field states what
    the band stopped counting, in the band's own closed window."""
    rows = [
        ("2026-09-20T23:00:00", 104.0, "daemon:restart"),  # ON the start edge — the band counts it
        ("2026-09-20T23:05:00", 51.0, "daemon:restart"),
        ("2026-09-20T23:10:00", 7.0, "daemon:restart"),  # ON the end edge: it lost its seconds after it
        ("2026-09-20T23:09:59.999", 7.0, "daemon:restart"),  # a millisecond before the end — inside
        ("2026-09-20T23:10:01", 99.0, "daemon:restart"),  # one second past the end: outside
        ("2026-09-20T23:02:00", 60.0, "unattributed"),  # not a restart
    ]
    dev = {"gaps": [{"at": a, "s": s, "cause": c} for a, s, c in rows]}
    assert si.restart_gaps(dev, T0, T0 + dt.timedelta(minutes=10)) == {
        "gaps": 3,
        "seconds": 162.0,
        "from": "2026-09-20T23:00:00",
        "to": "2026-09-20T23:10:00",
    }


def test_A_GAP_THAT_STARTS_AT_THE_DOFF_IS_NOT_A_CONTINUITY_FAILURE(tmp_path):
    """MEASURED on the capture box 2026-11-07: night 2026-11-06 FAILed on one unattributed 86 s gap of the
    Verity. The gap started at 06:03:02, the worn end and the last row of the worn file, and ran to the
    relink file. It lost nothing while the device was worn."""
    assert _cont(tmp_path, gaps=[("2026-09-20T23:03:00", 86.0, "unattributed")]) == {"status": "PASS", "reason": None}
    d = tmp_path / "inside"  # the control: the same gap one second earlier lies inside and fails the band
    d.mkdir()
    assert _cont(d, gaps=[("2026-09-20T23:02:59", 86.0, "unattributed")])["status"] == "FAIL"


def test_restart_gaps_REFUSES_A_HALF_OPEN_INTERVAL_even_when_the_rows_HOLD_a_restart():
    """Both edges or nothing. A band with one end missing has no closed window to exclude inside, and
    the rows here DO hold a restart — so a function that read the one end it had would publish an
    exclusion over an interval the band never scored. The previous shape of this control used rows with
    no restart in them, which made the refusal indistinguishable from *nothing to annotate*."""
    dev = {
        "gaps": [
            {"at": "2026-09-20T23:01:00", "s": 104.0, "cause": "daemon:restart"},
            {"at": "2026-09-20T23:05:00", "s": 51.0, "cause": "daemon:restart"},
        ]
    }
    assert si.restart_gaps(dev, None, T0 + dt.timedelta(minutes=10)) is None
    assert si.restart_gaps(dev, T0, None) is None
    assert si.restart_gaps(dev, None, None) is None
    assert si.restart_gaps(dev, T0, T0 + dt.timedelta(minutes=10)) is not None, "the control"


def test_restart_gaps_rounds_the_seconds_to_ONE_decimal():
    """The audit writes fractional seconds, and the field is read by a human beside a band reason. One
    decimal, pinned on a sum whose second and zeroth decimals differ from it."""
    dev = {
        "gaps": [
            {"at": "2026-09-20T23:01:00", "s": 0.25, "cause": "daemon:restart"},
            {"at": "2026-09-20T23:02:00", "s": 3.0, "cause": "daemon:restart"},
        ]
    }
    assert si.restart_gaps(dev, T0, T0 + dt.timedelta(minutes=10))["seconds"] == 3.2


def test_restart_gaps_is_None_when_NOTHING_was_excluded():
    """Four shapes of nothing: no interval, no rows, rows that are not a list, and no restart among
    them. `None` is the honest reading — the band hid nothing, so there is nothing to annotate, and a
    `{gaps: 0}` would claim the audit examined a set it never had (§∅)."""
    dev = {"gaps": [{"at": "2026-09-20T23:01:00", "s": 60.0, "cause": "unattributed"}]}
    assert si.restart_gaps(dev, None, T0) is None
    assert si.restart_gaps(dev, T0, None) is None
    assert si.restart_gaps({"gaps": "n/a"}, T0, T0 + dt.timedelta(minutes=10)) is None
    assert si.restart_gaps(None, T0, T0 + dt.timedelta(minutes=10)) is None
    assert si.restart_gaps(dev, T0, T0 + dt.timedelta(minutes=10)) is None


def test_the_RESTART_SECONDS_still_reach_the_LOSS_BAR(tmp_path):
    """The owner's other half, as for the declared pause: the band excludes it AND the accounting keeps
    it. Two consumers, two units — minutes in `by_cause`, seconds in the band reason."""
    import loss_audit

    at = dt.datetime(2026, 9, 27, 22, 38, 12)
    assert loss_audit.by_cause_of([(at, 104.0, si.RESTART)]) == {si.RESTART: 104.0 / 60.0}


def test_restart_gaps_travels_with_the_device_on_a_real_scored_night(tmp_path):
    """End to end through `score_devices`: the field is present on every scored device, `None` where
    nothing was excluded, and filled where the band dropped a restart."""
    _good_h10(tmp_path, gaps=[("2026-09-20T23:01:00", 104.0, "daemon:restart")])
    out = _bands(tmp_path)[H10["name"]]
    assert out["bands"]["continuity"]["status"] == "PASS"
    assert out["restart_gaps"] == {
        "gaps": 1,
        "seconds": 104.0,
        "from": "2026-09-20T23:00:00",
        "to": "2026-09-20T23:03:00",
    }
    clean = tmp_path / "clean"
    clean.mkdir()
    _good_h10(clean)
    assert _bands(clean)[H10["name"]]["restart_gaps"] is None


# ── the mutants the gate found in §1's own lines ────────────────────────────────────────────────────


def test_pre_cowear_counts_a_gap_that_starts_EXACTLY_at_the_worn_START():
    """The window is `[worn start, co-wear)`. A device's first gap can begin on its first row — the
    2026-10-05 ring's first gap is 30 s in, but a drop at the first sample is the same shape — and a
    window that excluded it would under-report the stretch nobody scored."""
    dev = {"gaps": [{"at": "2026-09-20T23:00:00", "s": 12.0, "cause": "unattributed"}]}
    out = si.pre_cowear(dev, T0, T0 + dt.timedelta(minutes=10))
    assert out["gaps"] == 1 and out["seconds"] == 12.0


def test_pre_cowear_rounds_the_seconds_to_ONE_decimal():
    dev = {
        "gaps": [
            {"at": "2026-09-20T23:01:00", "s": 0.25, "cause": "unattributed"},
            {"at": "2026-09-20T23:02:00", "s": 3.0, "cause": "unattributed"},
        ]
    }
    assert si.pre_cowear(dev, T0, T0 + dt.timedelta(minutes=10))["seconds"] == 3.2


def test_a_devices_FIRST_ROW_comes_from_a_STAMPED_span_never_from_an_unstamped_one(tmp_path):
    """Co-wear start is built from `_device_context`'s `first`, so a device with one readable file and
    one unreadable one must report the readable file's first row. An unstamped span carries `None` in
    both members and contributes no stamp (§∅) — it must not become the first row by selection."""
    _good_h10(tmp_path)
    (tmp_path / f"{BASE}_ECG.txt").rename(tmp_path / f"{BASE}_ECG.txt.keep")
    (tmp_path / f"{BASE}_ECG.txt").write_text("Phone timestamp;sensor timestamp [ns];ecg [uV]\n")  # header only
    (tmp_path / f"{BASE}_ECG.txt.keep").rename(tmp_path / f"{BASE}2_ECG.txt")
    ctx = si._device_context(str(tmp_path), H10, None)
    assert ctx["first"] == T0, "the stamped file's first row, not the unstamped file's None"
    assert len(ctx["spans"]) == 2 and any(v == (None, None) for v in ctx["spans"].values())


def test_a_band_edge_arrives_as_the_CIVIL_COMPONENTS_the_capture_wrote(monkeypatch):
    """`_band_civil` hands `worn_interval` a naive civil datetime, so its components are the capture's.

    A naive `fromtimestamp` gives the READER's rendering instead, and the two agree on a UTC runner —
    which is why this pins four zones rather than trusting the one it happens to run in. 02:30 is the
    previous day in New York and late morning in Tokyo, so a naive read is wrong in the date one way
    and in the hour the other."""
    import time as _time

    edge = 1792290600.0  # 2026-10-18 02:30 floating
    want = dt.datetime(2026, 10, 18, 2, 30, 0)
    for zone in ("UTC", "America/New_York", "Asia/Tokyo", "Australia/Sydney"):
        monkeypatch.setenv("TZ", zone)
        _time.tzset()
        got = si._band_civil(edge)
        assert got == want, f"the edge was read through {zone}"
        assert got.tzinfo is None, "worn_interval's ends are naive, so this one has to be too"


# ── THE BOX'S OWN RE-JUDGE KEEPS THE BAR IT HAD (residue 2026-10-20-a-re-judge-that-tears-the-ring) ──
# `loss_audit.JOB_SPANS` gives a gap that starts inside the box's `solid-night ... re-judged` bracket a
# name. The cause spent two weeks in `DAEMON_REGRESSION` as a declared holding position, where ONE bracket
# gap of any length failed a night. Heron measured the corpus and decided it under CLAUDE.md §7 on
# 2026-11-03: exactly one night carries such a gap, that night is NOT_APPLICABLE as a declared probe
# night, so no published verdict moves and the module's own rule decides — naming a cause must not move a
# verdict on its own. These gaps read `unattributed` before the attribution, so they keep that bar.


def test_the_box_s_own_re_judge_fails_the_band_the_way_the_unattributed_night_already_did(tmp_path):
    """The night of 2026-10-12 in both vocabularies. Six ring gaps inside the worn interval: five start
    inside a re-judge bracket and one does not. Before the attribution all six read `unattributed` and the
    band FAILed on the count; after it, five carry the program's own name and the band still FAILs on the
    same count, now naming the program. The status is what must not move on an attribution change."""
    five = [(f"2026-09-20T23:0{i // 2}:{10 + 30 * (i % 2)}", 13.0, "unattributed") for i in range(5)]
    lone = [("2026-09-20T23:02:40", 23.0, "unattributed")]
    before = _cont(tmp_path, gaps=five + lone)
    assert before["status"] == "FAIL" and before["reason"].startswith("6 unattributed gap(s)"), before
    d = tmp_path / "attributed"
    d.mkdir()
    after = _cont(d, gaps=[(t, s, si.REJUDGE) for t, s, _c in five] + lone)
    # the seconds are the gate's arithmetic, not mine: the prose is pinned, the total is computed
    total = sum(s for _t, s, _c in five + lone)
    assert after["status"] == "FAIL", after
    assert after["reason"] == (
        f"6 unattributed gap(s) (5 under a solid-night re-judge, {si.REJUDGE}), {total:.0f} s, inside the worn interval"
    ), after
    # and the lone gap alone — 23 s, under both bars — still PASSes: the count is what fails the night.
    d2 = tmp_path / "lone"
    d2.mkdir()
    assert _cont(d2, gaps=lone)["status"] == "PASS"


def test_a_lone_re_judge_gap_under_both_bars_passes_and_names_the_bracket(tmp_path):
    """One 17 s bracket gap: under 60 s and under the count, so it annotates rather than decides."""
    out = _cont(tmp_path, gaps=[("2026-09-20T23:01:00", 17.0, si.REJUDGE)])
    assert out["status"] == "PASS"
    assert out["reason"] == (
        f"counted discontinuity: 1 gap(s) inside a solid-night re-judge bracket ({si.REJUDGE}) inside "
        "the worn interval — counted toward the unattributed bar, which they stay under"
    ), out


def test_sixty_seconds_inside_re_judge_brackets_fail_the_band_on_minutes(tmp_path):
    """The seconds bar reaches a bracket gap too, so one long bracket fails on its own."""
    out = _cont(tmp_path, gaps=[("2026-09-20T23:01:00", 60.0, si.REJUDGE)])
    assert out["status"] == "FAIL"
    assert out["reason"] == (
        f"1 unattributed gap(s) (1 under a solid-night re-judge, {si.REJUDGE}), 60 s, inside the worn interval"
    ), out


def test_a_stall_and_a_re_judge_in_one_night_name_both_causes_in_one_clause(tmp_path):
    """Five gaps over the count bar: three under a stall, two inside a bracket. One clause names both,
    stall first, so neither cause can hide behind the other and the order is pinned."""
    gaps = [(f"2026-09-20T23:01:{s}0", 1.0, si.LOOP_STALL) for s in (1, 2, 3)]
    gaps += [(f"2026-09-20T23:01:{s}0", 1.0, si.REJUDGE) for s in (4, 5)]
    out = _cont(tmp_path, gaps=gaps)
    assert out["status"] == "FAIL"
    assert out["reason"].startswith(
        f"5 unattributed gap(s) (3 under an event-loop stall, {si.LOOP_STALL}; "
        f"2 under a solid-night re-judge, {si.REJUDGE}),"
    ), out


def test_a_stall_and_a_re_judge_under_the_bars_annotate_the_pass_in_a_pinned_order(tmp_path):
    """Both annotations on one PASS, stall first. A night can carry two counted causes and must name
    both; the ∅ half that annotates is worth nothing if one clause overwrites the other."""
    gaps = [("2026-09-20T23:01:10", 2.0, si.LOOP_STALL), ("2026-09-20T23:01:20", 3.0, si.REJUDGE)]
    out = _cont(tmp_path, gaps=gaps)
    assert out["status"] == "PASS"
    stall_at = out["reason"].index("under an event-loop stall")
    rejudge_at = out["reason"].index("inside a solid-night re-judge bracket")
    assert stall_at < rejudge_at, out
    assert out["reason"].count("counted discontinuity:") == 2, out


def test_a_re_judge_gap_outside_the_worn_interval_reaches_no_bar(tmp_path):
    """A bracket gap the band never sees cannot count: 23:10 is past this night's worn end."""
    assert _cont(tmp_path, gaps=[("2026-09-20T23:10:00", 900.0, si.REJUDGE)])["status"] == "PASS"


def test_the_re_judge_cause_counts_and_is_never_a_daemon_regression(tmp_path):
    """The drift pin for the 2026-11-03 decision. Membership is the whole rule, so it is asserted
    directly: a later session moving the cause back into the regression tuple fails here first."""
    assert si.REJUDGE not in si.DAEMON_REGRESSION, "a re-judge is not a fixed mechanism regressing"
    assert si.REJUDGE in si.COUNTED_UNEXPLAINED, "it keeps the bar its gaps had as `unattributed`"
    assert si.UNATTRIBUTED in si.COUNTED_UNEXPLAINED and si.LOOP_STALL in si.COUNTED_UNEXPLAINED
    assert si.RESTART not in si.COUNTED_UNEXPLAINED, "a declared restart is excluded, not counted"
    assert si.DECLARED_PAUSE not in si.COUNTED_UNEXPLAINED, "nor is a declared pause"
    # and a 99 s restart still PASSes, which is the owner's 2026-10-13 ruling read back through this set
    out = _cont(tmp_path, gaps=[("2026-09-20T23:01:00", 99.0, si.RESTART)])
    assert out["status"] == "PASS", out


def test_the_judge_and_the_audit_spell_the_re_judge_cause_alike():
    assert si.REJUDGE in {cause for cause, _a, _b in _la.JOB_SPANS}


# ── AN EVENT-LOOP STALL KEEPS THE BAR IT HAD (residue 2026-10-13-the-stall-that-tore-the-ring-is-invisible-…) ──
def test_five_stall_gaps_fail_the_band_as_five_unattributed_gaps_did(tmp_path):
    five = [(f"2026-09-20T23:01:{s}0", 1.0, si.LOOP_STALL) for s in (1, 2, 3)] + [
        (f"2026-09-20T23:01:{s}0", 1.0, "unattributed") for s in (4, 5)
    ]
    out = _cont(tmp_path, gaps=five)
    assert out["status"] == "FAIL"
    assert out["reason"].startswith("5 unattributed gap(s) (3 under an event-loop stall, daemon:event-loop stall)")


def test_five_plain_unattributed_gaps_name_no_event_loop_stall(tmp_path):
    # with no stall among the gaps, the reason carries no stall clause (survivor `(stalled) or True`)
    five = [(f"2026-09-20T23:01:{s}0", 1.0, "unattributed") for s in (1, 2, 3, 4, 5)]
    out = _cont(tmp_path, gaps=five)
    assert out["status"] == "FAIL"
    assert out["reason"].startswith("5 unattributed gap(s), 5 s, inside the worn interval")
    assert "event-loop stall" not in out["reason"]


def test_one_stall_gap_passes_the_band_and_names_itself(tmp_path):
    out = _cont(tmp_path, gaps=[("2026-09-20T23:01:00", 17.0, si.LOOP_STALL)])
    assert out["status"] == "PASS"
    assert "1 gap(s) under an event-loop stall (daemon:event-loop stall)" in out["reason"]


def test_sixty_seconds_under_stalls_fail_the_band_on_minutes(tmp_path):
    assert _cont(tmp_path, gaps=[("2026-09-20T23:01:00", 60.0, si.LOOP_STALL)])["status"] == "FAIL"


def test_the_judge_and_the_audit_spell_the_stall_cause_alike():
    assert si.LOOP_STALL == _la.LOOP_STALL


# ── `clocks` reads the sidecar's own `failures=` count ──────────────────────────────────────────────
# Four control arms below RED without the consumer: a lost write leaves both row counts intact, so the
# band answered PASS over a file that says on its own final line that it lost the evidence.


def test_a_sidecar_that_reports_a_FAILED_WRITE_is_refused_not_believed(tmp_path):
    """The manufactured negative of §∅. `writers.py` counts `failures` after a seam row or a `# pmd`
    note raises, and both handlers swallow — an annotation must never end a recording. `seams` follows
    its row, so a row that never landed keeps `claimed == rows`; `examined` precedes the write, so it
    still counts the sample. A night that lost every seam row therefore read exactly like a night with
    no seam."""
    _seams_raw(
        tmp_path,
        [
            "# stream=ecg rule=clock-seam bound_ms=60000 unit=ms basis=device-minus-host",
            "phone_ts;idx",
            "# final stream=ecg seams=0 examined=74605 failures=1",
        ],
    )
    got = si.clocks(str(tmp_path), "H10")
    assert got["status"] == "UNKNOWN", ("a file that reports a lost write cannot answer the band", got)
    assert "ECGSEAMS" in got["reason"], got["reason"]


def test_the_refusal_counts_LOST_WRITES_and_calls_none_of_them_a_seam(tmp_path):
    """The field cannot say WHICH write was lost — a seam row and a `# pmd` note increment the same
    counter. So the reason names both causes and converts the count into neither. `2 seams were lost`
    would be a measurement the file does not carry, and the band must not claim the clock was never
    compared either: 74,605 comparisons did happen."""
    _seams_raw(
        tmp_path,
        [
            "# stream=ecg rule=clock-seam bound_ms=60000 unit=ms basis=device-minus-host",
            "phone_ts;idx",
            "# final stream=ecg seams=0 examined=74605 failures=2",
        ],
    )
    reason = si.clocks(str(tmp_path), "H10")["reason"]
    # THE COUNT CARRIES ITS SIGN. `"2 failed write" in reason` also matches `-2 failed write(s)`,
    # so a sign flip in the summation survived it. The verb pins the token that precedes the count.
    assert "reports 2 failed write(s)" in reason, reason
    assert "2 seam" not in reason, ("the count is writes, not seams", reason)
    assert "note" in reason, ("both causes are named, because the field cannot separate them", reason)


def test_failures_are_SUMMED_across_sessions_not_taken_from_one_final_line(tmp_path):
    """A resumed file-set writes one `# final` per writer instance, exactly as `examined` is summed.
    2 then 1 discriminates three readings: the sum is 3, the first line alone says 2, and the last line
    alone says 1."""
    _seams_raw(
        tmp_path,
        [
            "# stream=ecg rule=clock-seam bound_ms=60000 unit=ms basis=device-minus-host",
            "phone_ts;idx",
            "# final stream=ecg seams=0 examined=74605 failures=2",
            "# final stream=ecg seams=0 examined=3577 failures=1",
        ],
    )
    reason = si.clocks(str(tmp_path), "H10")["reason"]
    # Pinned with the verb, for the reason the arm above states: a substring of the count alone
    # reads the same under a sign flip.
    assert "reports 3 failed write(s)" in reason, reason


def test_a_SECOND_sidecar_reporting_a_lost_write_is_reached(tmp_path):
    """EVERY sidecar of the band is read before the band answers. The old loop decided inside itself,
    so the first file with `examined > 0` returned PASS and the files after it were never opened. The
    ACC sidecar here sorts first and is clean; the ECG one reports the loss."""
    _seams_raw(tmp_path, ["phone_ts;idx", "# final stream=acc seams=0 examined=10"], stream="ACC")
    _seams_raw(tmp_path, ["phone_ts;idx", "# final stream=ecg seams=0 examined=10 failures=1"])
    got = si.clocks(str(tmp_path), "H10")
    assert got["status"] == "UNKNOWN", ("a refusal the second file earns must be reachable", got)
    assert "ECGSEAMS" in got["reason"], got["reason"]


def test_a_sidecar_with_NO_failures_field_keeps_todays_answer(tmp_path):
    """ADDITIVE, and §∅: a sidecar written before `writers.py` published the field carries two groups,
    not three. An absent field is null — it says the writer did not report, which is not the claim that
    no write was lost. Reading it as a zero would be the same manufacture one layer up."""
    _seams_raw(
        tmp_path,
        [
            "# stream=ecg rule=clock-seam bound_ms=60000 unit=ms basis=device-minus-host",
            "phone_ts;idx",
            "# final stream=ecg seams=0 examined=74605",
        ],
    )
    assert si.clocks(str(tmp_path), "H10")["status"] == "PASS", "74,605 comparisons, nothing reported"


def test_a_reported_ZERO_passes(tmp_path):
    """The positive arm of the same field: the writer looked and lost nothing."""
    _seams_raw(
        tmp_path,
        [
            "# stream=ecg rule=clock-seam bound_ms=60000 unit=ms basis=device-minus-host",
            "phone_ts;idx",
            "# final stream=ecg seams=0 examined=74605 failures=0",
        ],
    )
    assert si.clocks(str(tmp_path), "H10")["status"] == "PASS"


# ── §3.4 continuity: a gap the ring declared empty is explained, not a band failure ─────────────────────
#
# Decided under CLAUDE.md §7 on 2026-11-18 (Wren). The night of 2026-11-17 FAILed on two ring gaps,
# 48 s and 66 s, across which the ring sent frames with no SpO2 value.


def test_PLANT_gaps_the_ring_declared_EMPTY_PASS_and_the_BAND_NAMES_THEM(tmp_path):
    """The 2026-11-17 shape: 114 s over the 60 s bar, every second of it declared empty by the ring."""
    out = _cont(
        tmp_path,
        gaps=[
            ("2026-09-20T23:01:00", 48.0, si.DEVICE_NO_READING),
            ("2026-09-20T23:01:53", 66.0, si.DEVICE_NO_READING),
        ],
    )
    assert si.DEVICE_NO_READING == "device:no reading"
    assert out == {
        "status": "PASS",
        "reason": (
            f"explained discontinuity: 2 gap(s), 114 s, with no ring reading ({si.DEVICE_NO_READING}) inside "
            "the worn interval — the ring sent frames with no value, counted toward the LOSS bar, not a "
            "band failure"
        ),
    }, out


def test_PLANT_a_no_reading_gap_cannot_SOFTEN_the_unattributed_bar_beside_it(tmp_path):
    """The annotation sits at the PASS. Unattributed seconds over the bar still FAIL the band."""
    out = _cont(
        tmp_path,
        gaps=[
            ("2026-09-20T23:01:00", 48.0, si.DEVICE_NO_READING),
            ("2026-09-20T23:02:00", 61.0, "unattributed"),
        ],
    )
    assert out == {"status": "FAIL", "reason": "1 unattributed gap(s), 61 s, inside the worn interval"}, out


# ── A8 · §3.3's sibling clause and the relink window (Kestrel, 2026-12-13) ──────────────────────────


def _quiet(at="2026-12-11T04:57:11", reason="quiet-end-unclassified"):
    return {"wear": {"available": True, "worn_end": {"at": at, "reason": reason}}}


def _sib(at="2026-12-11T04:57:10", reason="doff", rows=("2026-12-11T04:59:04",), available=True):
    ends = [{"end_at": r} for r in rows] + [{"usable": False, "reason": "under 30 epochs of 10 s"}]
    return {"wear": {"available": available, "worn_end": {"at": at, "reason": reason}, "ends": ends}}


def test_a_quiet_end_beside_a_sibling_doff_with_the_radio_up_stands_as_the_worn_end():
    """Night 2026-12-10: the ring and the H10 doffed at 04:57, the Verity stopped one second later with no
    relink, and the H10 delivered rows to 04:59:04. §3.3's second clause decides it."""
    got = si.sibling_basis(_quiet(), [_sib()])
    assert got == (
        "worn end `quiet-end-unclassified` at 04:57:11 stands (§3.3, A8): the last body-sibling doffed at "
        "04:57:10, and a sibling stream delivered rows to 04:59:04, past this end"
    )
    # the LATEST delivered row is the one named
    assert "rows to 05:00:00" in si.sibling_basis(_quiet(), [_sib(rows=("2026-12-11T05:00:00", "2026-12-11T04:59:04"))])


def test_the_sibling_clause_refuses_every_missing_piece():
    assert si.sibling_basis(None, [_sib()]) is None
    assert si.sibling_basis({"wear": None}, [_sib()]) is None
    assert si.sibling_basis({"wear": {"available": True, "worn_end": None}}, [_sib()]) is None
    assert si.sibling_basis(_quiet(reason="link-loss"), [_sib()]) is None, "a relinked stream is not this clause"
    assert si.sibling_basis(_quiet(at=None), [_sib()]) is None
    assert si.sibling_basis(_quiet(), []) is None
    assert si.sibling_basis(_quiet(), [{}]) is None
    assert si.sibling_basis(_quiet(), [_sib(available=False)]) is None
    assert si.sibling_basis(_quiet(), [{"wear": {"available": True, "worn_end": None, "ends": []}}]) is None
    assert si.sibling_basis(_quiet(), [_sib(at=None)]) is None
    assert si.sibling_basis(_quiet(), [_sib(reason="quiet-end-unclassified")]) is None, "no device-positive removal"


def test_the_last_sibling_to_end_must_be_the_one_that_doffed():
    """The brief's danger case: the Verity dies beside a ring doff while the H10 beats on. The LAST
    body-sibling to end decides, so a later non-doff end refuses whatever order the siblings come in."""
    early_doff, late_quiet = _sib(at="2026-12-11T04:57:00"), _sib(at="2026-12-11T05:20:00", reason="link-loss")
    assert si.sibling_basis(_quiet(), [early_doff, late_quiet]) is None
    assert si.sibling_basis(_quiet(), [late_quiet, early_doff]) is None
    late_doff, early_quiet = _sib(at="2026-12-11T05:20:00"), _sib(at="2026-12-11T04:50:00", reason="link-loss")
    assert si.sibling_basis(_quiet(), [early_quiet, late_doff]) is not None
    assert si.sibling_basis(_quiet(), [late_doff, early_quiet]) is not None


def test_the_sibling_window_is_thirty_minutes_either_way_inclusive():
    rows = ("2026-12-11T06:00:00",)
    assert si.sibling_basis(_quiet(), [_sib(at="2026-12-11T04:27:11", rows=rows)]) is not None
    assert si.sibling_basis(_quiet(), [_sib(at="2026-12-11T04:27:10", rows=rows)]) is None
    assert si.sibling_basis(_quiet(), [_sib(at="2026-12-11T05:27:11", rows=rows)]) is not None
    assert si.sibling_basis(_quiet(), [_sib(at="2026-12-11T05:27:12", rows=rows)]) is None


def test_the_radio_must_have_delivered_a_row_after_the_end():
    """Every device stopping together is also what a box crash looks like (§3.3)."""
    assert si.sibling_basis(_quiet(), [_sib(rows=("2026-12-11T04:57:11",))]) is None
    assert si.sibling_basis(_quiet(), [_sib(rows=())]) is None
    assert si.sibling_basis(_quiet(), [_sib(rows=("2026-12-11T04:57:12",))]) is not None


def test_worn_interval_takes_the_sibling_clause_and_refuses_without_it(tmp_path):
    _ecg(tmp_path)
    p = str(tmp_path / f"{BASE}_ECG.txt")
    spans = {p: si.first_last(p)}
    me = _quiet(at="2026-09-20T23:03:00")
    sib = _sib(at="2026-09-20T23:02:58", rows=("2026-09-20T23:03:30",))
    assert si.worn_interval(me, [p], spans, [sib]) == (T0, dt.datetime(2026, 9, 20, 23, 3), None)
    assert "doff or loss, indistinguishable" in si.worn_interval(me, [p], spans)[2]


def test_score_devices_reads_the_siblings_and_names_the_basis(tmp_path):
    """The whole path: a second expected device's audit entry is the sibling, and the basis travels on
    the device as `worn_end` — absent on a device whose own doff set its end."""
    _good_h10(tmp_path, reason="quiet-end-unclassified")
    audit = json.loads((tmp_path / "LOSS-AUDIT.json").read_text())
    sib_name = "Polar H10 SIBLING"
    audit["devices"][sib_name] = dict(
        audit["devices"][H10["name"]], **_sib(at="2026-09-20T23:02:58", rows=("2026-09-20T23:03:30",))
    )
    (tmp_path / "LOSS-AUDIT.json").write_text(json.dumps(audit))
    out = _bands(tmp_path, devices=(H10, {"name": sib_name, "model": "H10"}))
    assert out[H10["name"]]["bands"]["continuity"]["status"] == "PASS"
    assert "the last body-sibling doffed at 23:02:58" in out[H10["name"]]["worn_end"]
    assert "worn_end" not in out[sib_name]
    alone = tmp_path / "alone"
    alone.mkdir()
    _good_h10(alone, reason="quiet-end-unclassified")
    solo = _bands(alone)[H10["name"]]
    assert solo["bands"]["continuity"]["status"] == "UNKNOWN" and "worn_end" not in solo


def _relink_dev(gaps, ends=None, files=None):
    """A device whose first file ended `link-loss` at 23:01:00 and relinked into a file starting 23:01:30."""
    return {
        "files": files
        if files is not None
        else [
            {"file": f"{BASE}_ECG.txt", "first": "2026-09-20T23:00:00"},
            {"file": "relinked", "first": "2026-09-20T23:01:30"},
        ],
        "wear": {
            "available": True,
            "ends": ends
            if ends is not None
            else [{"usable": True, "reason": "link-loss", "end_at": "2026-09-20T23:01:00"}],
        },
        "gaps": [{"at": a, "s": s, "cause": c} for a, s, c in gaps],
    }


FOUR = [(f"2026-09-20T23:00:{10 * i}", 0.2, "unattributed") for i in range(1, 5)]


def _relink_cont(tmp_path, extra, **kw):
    _ecg(tmp_path)
    p = str(tmp_path / f"{BASE}_ECG.txt")
    dev = _relink_dev(FOUR + extra, **kw)
    return si.continuity({"journal": "read"}, dev, T0, T0 + dt.timedelta(seconds=180), {p: si.first_last(p)})


def test_a_gap_across_a_link_loss_relink_moves_to_the_link_bar(tmp_path):
    """Night 2026-12-12: the 62 s from the `link-loss` end to the relinked file, and a 3 s hole at that
    file's first row, failed the count bar as unattributed. The audit's own wear end names them."""
    out = _relink_cont(tmp_path, [("2026-09-20T23:01:00", 1.0, "unattributed")])
    assert out == {
        "status": "PASS",
        "reason": "explained discontinuity: 1 gap(s), 1 s, across a link-loss relink "
        f"({si.RELINK}) inside the worn interval — counted toward the link bar, not the unattributed bar",
    }
    # the seconds are LINK seconds: 2 s over 180 s is past the 1 % link bar
    d = tmp_path / "long"
    d.mkdir()
    assert _relink_cont(d, [("2026-09-20T23:01:00", 2.0, "unattributed")])["reason"].startswith("link drops 2 s")


@pytest.mark.parametrize(
    "at, attributed",
    [
        ("2026-09-20T23:00:59", False),  # one second before the end's last row
        ("2026-09-20T23:01:00", True),  # the end's last row
        ("2026-09-20T23:01:45", True),  # the relinked file's first row + ATTRIB_WINDOW_S
        ("2026-09-20T23:01:46", False),
    ],
)
def test_the_relink_window_runs_from_the_end_to_the_relinked_first_row_plus_the_backward_window(
    tmp_path, at, attributed
):
    out = _relink_cont(tmp_path, [(at, 1.0, "unattributed")])
    assert out["status"] == ("PASS" if attributed else "FAIL"), out


def test_the_relink_window_refuses_what_the_wear_end_does_not_say(tmp_path):
    gap = [("2026-09-20T23:01:00", 1.0, "unattributed")]
    cases = {
        "unusable": dict(ends=[{"usable": False, "reason": "link-loss", "end_at": "2026-09-20T23:01:00"}]),
        "doff": dict(ends=[{"usable": True, "reason": "doff", "end_at": "2026-09-20T23:01:00"}]),
        "no end stamp": dict(ends=[{"usable": True, "reason": "link-loss"}, "not a dict"]),
        "no later file": dict(files=[{"file": f"{BASE}_ECG.txt", "first": "2026-09-20T23:00:00"}, {"file": "x"}, "y"]),
    }
    for name, kw in cases.items():
        d = tmp_path / name.replace(" ", "-")
        d.mkdir()
        assert _relink_cont(d, gap, **kw)["status"] == "FAIL", name


def test_a_named_cause_inside_the_relink_window_keeps_its_name(tmp_path):
    out = _relink_cont(tmp_path, [("2026-09-20T23:01:10", 1.0, "daemon:clock re-sync")])
    assert out == {"status": "FAIL", "reason": "daemon regression inside the worn interval: daemon:clock re-sync"}


def test_the_relink_lands_in_the_first_file_that_starts_after_the_end(tmp_path):
    """Sorted, and strictly after: a file starting ON the end's last row is not the relink, and a list
    out of time order must not pick the later file."""
    on_end = [
        {"file": f"{BASE}_ECG.txt", "first": "2026-09-20T23:00:00"},
        {"file": "same-second", "first": "2026-09-20T23:01:00"},
        {"file": "relinked", "first": "2026-09-20T23:01:30"},
    ]
    assert _relink_cont(tmp_path, [("2026-09-20T23:01:40", 1.0, "unattributed")], files=on_end)["status"] == "PASS"
    d = tmp_path / "order"
    d.mkdir()
    shuffled = [
        {"file": "later", "first": "2026-09-20T23:02:00"},
        {"file": f"{BASE}_ECG.txt", "first": "2026-09-20T23:00:00"},
        {"file": "relinked", "first": "2026-09-20T23:01:30"},
    ]
    assert _relink_cont(d, [("2026-09-20T23:01:50", 1.0, "unattributed")], files=shuffled)["status"] == "FAIL"


def test_an_older_audit_with_no_wear_ends_gives_no_relink_window():
    assert si.relink_windows({"wear": None}) == []
    assert si.relink_windows({"wear": {"available": True}}) == []


def test_an_UNUSABLE_end_before_a_usable_link_loss_end_does_not_hide_the_later_one():
    """`relink_windows` skips an end that it cannot use and reads on. The usable `link-loss` end after it
    still gives its window."""
    dev = _relink_dev(
        [],
        ends=[
            {"usable": False, "reason": "link-loss", "end_at": "2026-09-20T23:00:30"},
            {"usable": True, "reason": "link-loss", "end_at": "2026-09-20T23:01:00"},
        ],
    )
    assert si.relink_windows(dev) == [(dt.datetime(2026, 9, 20, 23, 1), dt.datetime(2026, 9, 20, 23, 1, 45))]


def test_a_primary_START_stamp_alone_gives_the_interval_a_start_and_an_END_stamp_alone_does_not():
    """`worn_interval` reads each primary's FIRST row stamp. A file with a first stamp and no last stamp
    still starts the interval, and a file with only a last stamp does not."""
    t = dt.datetime(2026, 9, 20, 23, 0)
    assert si.worn_interval(None, ["p"], {"p": (t, None)})[2] == f"{si.LOSS_AUDIT_NAME} has no entry for this device"
    assert si.worn_interval(None, ["p"], {"p": (None, t)})[2] == "the primary stream carries no readable row stamp"


def test_a_device_whose_worn_interval_is_REFUSED_carries_no_sibling_basis(tmp_path):
    """The sibling basis names why an end stands as the worn end. When `worn_interval` refuses for another
    reason (here the device's own wear is unavailable), no end stands, so the device carries no basis."""
    _good_h10(tmp_path, reason="quiet-end-unclassified")
    audit = json.loads((tmp_path / "LOSS-AUDIT.json").read_text())
    sib_name = "Polar H10 SIBLING"
    me = audit["devices"][H10["name"]]
    audit["devices"][sib_name] = dict(me, **_sib(at="2026-09-20T23:02:58", rows=("2026-09-20T23:03:30",)))
    me["wear"] = dict(me["wear"], available=False, reason="test: wear withheld")
    (tmp_path / "LOSS-AUDIT.json").write_text(json.dumps(audit))
    out = _bands(tmp_path, devices=(H10, {"name": sib_name, "model": "H10"}))
    assert out[H10["name"]]["bands"]["continuity"]["status"] == "UNKNOWN"
    assert "worn_end" not in out[H10["name"]]


def test_ENDS_IN_BAND_reads_a_boundary_row_in_the_FLOATING_frame_of_its_band(monkeypatch):
    """A file-less boundary row's `at` is the capture's naive CIVIL stamp and `band[1]` is a FLOATING
    edge (`band_of` → `nightqc.night_band`). `.timestamp()` on the naive stamp resolves it through the
    READER's zone, so the row was kept or dropped by where the reader sat: on a New York reader a gap
    ending one second inside the band read four hours past it (API sweep, 2026-12-13). CLAUDE.md §🔒 asks
    for an identical clock under a changed `TZ`, so this pins four zones rather than trusting the one it
    runs in."""
    import time as _time

    band = si.band_of("2026-10-09")
    edge = si._band_civil(band[1] - 60).isoformat()  # 2026-10-10 09:59:00 as the capture wrote it
    assert edge == "2026-10-10T09:59:00", edge
    for zone in ("UTC", "America/New_York", "Asia/Tokyo", "Australia/Sydney"):
        monkeypatch.setenv("TZ", zone)
        _time.tzset()
        inside = si._ends_in_band({"at": edge, "s": 59.0, "file": None}, band)
        assert inside is True, f"a gap ending 1 s inside the band was dropped when read through {zone}"
        past = si._ends_in_band({"at": edge, "s": 60.0, "file": None}, band)
        assert past is False, f"a gap ending AT the band's end was kept when read through {zone}"


# ── a reset of the ring clock, by its real name and its span (Tern #23726, read 27 J1) ──────────────────

RESET = "reset-suspect"


def test_the_band_reads_the_WORD_THAT_THE_DAEMON_WRITES():
    import writers

    assert writers.RTC_RESET_EVENT == RESET


def test_a_RESET_names_its_offset_and_the_read_before_it(tmp_path):
    rows = [(0.0, "push", None), (120.0, "read", -0.5), (3000.0, RESET, -95.0), (3600.0, "read", -0.4)]
    out = _rtc(tmp_path, rows)
    assert out["reason"] == (
        "the RTC was RESET 1 time(s) this night, first seen at 23:50:00 (-95.0 s off the host, "
        "after the read at 23:02:00) — the disciplined time was lost"
    ), out["reason"]


def test_a_RESET_with_no_read_before_it_says_so(tmp_path):
    out = _rtc(tmp_path, [(60.0, RESET, 7200.0), (600.0, "read", -0.4)])
    assert (
        out["status"] == "FAIL" and "(+7200.0 s off the host, with no read before it in the logs)" in out["reason"]
    ), out


def _resets(*rows, end=1000.0):
    ev = [(T0 + dt.timedelta(seconds=s), k, None if k == "push" else -95.0) for s, k in rows]
    return [(at - T0).total_seconds() for _prev, at, _off in si.rtc_resets(ev, T0, T0 + dt.timedelta(seconds=end))]


def test_a_reset_BEFORE_the_worn_interval_fails_it_unless_a_push_came_before_the_start():
    """The row gives the time of the read that saw the jump. Ruling: a push before the worn start repairs it."""
    assert _resets((-900, "read"), (-600, RESET)) == [-600.0], "no push set the clock again"
    assert _resets((-900, "read"), (-600, RESET), (-300, "push")) == [], "a push before the worn start did"
    assert _resets((-900, "read"), (-600, RESET), (0, "push")) == [], "a push AT the worn start is in time"
    assert _resets((-900, "read"), (-600, RESET), (1, "push")) == [-600.0], "one second later it is not"
    assert _resets((-950, "push"), (-900, "read"), (-600, RESET)) == [-600.0], "a push before the reset repairs nothing"


def test_a_reset_seen_IN_the_worn_interval_fails_it_also_with_a_push_after_it():
    assert _resets((-900, "read"), (300, RESET), (301, "push")) == [300.0]
    assert _resets((-900, "read"), (0, RESET), (0.5, "push")) == [0.0], "a read AT the start is inside"


def test_the_SPAN_of_a_reset_seen_after_the_worn_end_reaches_back_into_it():
    """The reset lies between two reads. When the first one is inside the wear, the reset can be too."""
    assert _resets((900, "read"), (1500, RESET)) == [1500.0]
    assert _resets((1000, "read"), (1500, RESET)) == [1500.0], "a read AT the worn end touches it"
    assert _resets((1001, "read"), (1500, RESET)) == [], "the whole span is after the wear"


def test_a_PUSH_INSIDE_THE_SPAN_is_our_own_correction_and_no_reset():
    assert _resets((100, "read"), (200, "push"), (300, RESET)) == []
    assert _resets((200, "push"), (300, RESET)) == [], "and with no read before it"
    assert _resets((100, "push"), (100, "read"), (300, RESET)) == [], "a push at the time of the read before"
    assert _resets((100, "read"), (300, "push"), (300, RESET)) == [], "a push at the time of the row"
    assert _resets((50, "push"), (100, "read"), (300, RESET)) == [300.0], "a push before that read explains nothing"
    assert _resets((100, "read"), (300, RESET), (400, "push")) == [300.0]


def test_a_second_reset_reads_the_first_one_as_the_read_before_it():
    assert _resets((-900, "read"), (-600, RESET), (-300, "push"), (300, RESET)) == [], "that push is in its span"
    assert _resets((100, RESET), (300, RESET)) == [100.0, 300.0]


# ── the shift search goes on after a recorded step (Tern #23726, read 27 J2) ────────────────────────────


def _ms(sec):
    return A5_T0_MS + sec * 1000.0


def test_a_RECORDED_step_does_not_hide_a_SMALLER_one_that_nobody_recorded():
    """🔴 The strongest shift was the only one that got a judgement. A recorded step of 30 s then passed the
    night over a step of 5 s with no record, on each side of it."""
    after = _scan([(0.0, 0.0), (400.0, 30_000.0), (1000.0, 35_000.0)], span_s=1500.0)
    out = si.unrecorded_shift(after, [_ms(400)], 2.0)
    assert out["status"] == "UNKNOWN" and f"+5 s persistent shift at {_at(1000.0)}" in out["reason"], out
    before = _scan([(0.0, 0.0), (400.0, 5_000.0), (1000.0, 35_000.0)], span_s=1500.0)
    out = si.unrecorded_shift(before, [_ms(1000)], 2.0)
    assert out["status"] == "UNKNOWN" and f"+5 s persistent shift at {_at(400.0)}" in out["reason"], out


def test_the_anchor_AT_the_recorded_step_belongs_to_the_side_after_it():
    """The population is part of the answer. The side after the step is too short to hold a vantage, so one
    anchor on the wrong side would show as one vantage more."""
    scan = _scan([(0.0, 0.0), (400.0, 5_000.0), (800.0, 35_000.0)], span_s=900.0)
    out = si.unrecorded_shift(scan, [_ms(800)], 2.0)
    assert f"+5 s persistent shift at {_at(400.0)}" in out["reason"], out
    assert out["vantages"] == 129, out


def test_each_step_with_a_record_leaves_no_candidate():
    scan = _scan([(0.0, 0.0), (400.0, 30_000.0), (1000.0, 35_000.0)], span_s=1500.0)
    assert si.unrecorded_shift(scan, [_ms(400), _ms(1000)], 2.0) is None


def test_of_two_shifts_with_no_record_the_STRONGER_one_is_named_on_either_side():
    for levels, at in (
        ([(0.0, 0.0), (400.0, 3_000.0), (1000.0, 33_000.0), (1600.0, 28_000.0)], 1600.0),
        ([(0.0, 0.0), (400.0, -5_000.0), (1000.0, 25_000.0), (1600.0, 28_000.0)], 400.0),
    ):
        out = si.unrecorded_shift(_scan(levels, span_s=2100.0), [_ms(1000)], 2.0)
        assert f"-5 s persistent shift at {_at(at)}" in out["reason"], out["reason"]


def test_a_CONCEDED_step_does_not_hide_one_that_nobody_recorded():
    scan = _scan([(0.0, 0.0), (400.0, 30_000.0), (1000.0, 35_000.0)], span_s=1500.0)
    out = si.unrecorded_shift(scan, [_ms(400), _ms(400) + 1000.0], 2.0)
    assert out["status"] == "UNKNOWN" and "+5 s persistent shift" in out["reason"], out


def test_TWO_conceded_steps_are_both_named_in_time_order():
    """The larger one is found first and it is the later one, so the order comes from the time."""
    scan = _scan([(0.0, 0.0), (400.0, 5_000.0), (1000.0, 35_000.0)], span_s=1500.0)
    recs = [_ms(400), _ms(400) + 1000.0, _ms(1000), _ms(1000) + 1000.0]
    out = si.unrecorded_shift(scan, recs, 2.0)
    assert out["status"] == "PASS", out
    first, second = out["reason"].split("; ")
    assert _at(400.0) in first and _at(1000.0) in second, out["reason"]
    assert out["coverage"].count("; ") == 1, out["coverage"]
    assert (
        out["vantages"] > si.unrecorded_shift(_scan([(0.0, 0.0), (700.0, 5_000.0)], span_s=1500.0), [], 2.0)["vantages"]
    )


# ── a file boundary that no clock log can place (Tern #23726, read 27 J4) ───────────────────────────────


def _unplaced(tmp_path, last, first="2026-09-20T23:20:00", **audit):
    _good_h10(tmp_path, **audit)
    p = tmp_path / "LOSS-AUDIT.json"
    obj = json.loads(p.read_text())
    one, two = f"{BASE}_ECG.txt", "Polar_H10_02849638_20260920232000_ECG.txt"
    obj["devices"][H10["name"]].update(
        files=[{"file": one, "last": last}, {"file": two, "first": first}],
        boundaries_unjudged=[{"after": one, "before": two, "reason": "clock-log-unreadable"}],
    )
    p.write_text(json.dumps(obj))
    return _bands(tmp_path)[H10["name"]]["bands"]["continuity"]


def test_a_BOUNDARY_WITH_NO_JUDGEMENT_inside_the_wear_is_UNKNOWN_and_not_a_pass(tmp_path):
    out = _unplaced(tmp_path, "2026-09-20T23:01:00")
    assert out["status"] == "UNKNOWN", out
    assert out["reason"] == (
        "1 file boundary(ies) inside the worn interval have no judgement — clock-log-unreadable, "
        f"first after `{BASE}_ECG.txt`"
    ), out["reason"]


def test_a_boundary_with_no_judgement_OUTSIDE_the_wear_or_with_no_row_on_a_side_is_no_question(tmp_path):
    for i, (last, first) in enumerate(
        (
            ("2026-09-20T23:03:00", "2026-09-20T23:20:00"),  # AT the worn end: it lost nothing inside the wear
            ("2026-09-20T22:59:59", "2026-09-20T23:20:00"),
            (None, "2026-09-20T23:20:00"),
            ("2026-09-20T23:01:00", None),
        )
    ):
        d = tmp_path / str(i)
        d.mkdir()
        assert _unplaced(d, last, first)["status"] == "PASS", (last, first)


def test_a_loss_that_IS_known_decides_before_the_boundary(tmp_path):
    out = _unplaced(tmp_path, "2026-09-20T23:01:00", gaps=[("2026-09-20T23:01:00", 400, "unattributed")])
    assert out["status"] == "FAIL", out


# ── what the mutant check of the split branch found with no test (2026-12-25) ───────────────────────────


def test_a_boundary_whose_last_row_is_AT_the_worn_start_is_inside_the_wear(tmp_path):
    out = _unplaced(tmp_path, "2026-09-20T23:00:00")
    assert out["status"] == "UNKNOWN" and "1 file boundary(ies)" in out["reason"], out


def test_a_backlog_in_the_window_AFTER_the_shift_is_named_as_that_window():
    at = A5_T0_MS + 200_000.0
    scan = _scan([(0.0, 0.0), (200.0, 4000.0)])
    for b in range(int((at + si.A5_AFTER_MS[0]) // si.A5_BIN_MS), max(scan["row_bins"]) + 1):
        scan["row_bins"][b] *= 2
    out = si.unrecorded_shift(scan, [], 2.0)
    assert "latency regime — the after window delivered" in out["reason"], out["reason"]


def _two_stretches(first, second):
    """Two axes with a hole of more than `A5_REANCHOR_S` between them, in one scan, and each one alone.

    The device clock starts again on the second axis, as it does after a real reconnect."""
    one, two = _scan(first), _scan(second)
    shift = one["anchors"][-1][0] - A5_T0_MS + 2 * si.A5_REANCHOR_MS
    moved = [(t + shift, d + shift) for t, d in two["anchors"]]
    bins = {b: 20 for b in range(min(one["row_bins"]), int((moved[-1][0] + 200_000) // si.A5_BIN_MS) + 1)}
    both = dict(one, anchors=one["anchors"] + moved, row_bins=bins, last_row_ms=moved[-1][0] + 200_000)
    return both, one, two, shift / 1000.0


def test_a_shift_in_the_FIRST_stretch_stays_when_the_second_one_is_quiet():
    both, one, two, _s = _two_stretches([(0.0, 0.0), (200.0, 4000.0)], [(0.0, 0.0), (200.0, 4000.0)])
    alone = si.unrecorded_shift(one, [], 2.0)["vantages"]
    assert si.unrecorded_shift(both, [], 2.0)["vantages"] == 2 * alone, "the population is the sum of the stretches"
    both, *_ = _two_stretches([(0.0, 0.0), (200.0, 4000.0)], [(0.0, 0.0)])
    out = si.unrecorded_shift(both, [], 2.0)
    assert out is not None and f"+4 s persistent shift at {_at(200.0)}" in out["reason"], out


def test_of_two_shifts_of_ONE_size_the_first_is_named():
    both, *_ = _two_stretches([(0.0, 0.0), (200.0, 4000.0)], [(0.0, 0.0), (200.0, 4000.0)])
    assert f"shift at {_at(200.0)}" in si.unrecorded_shift(both, [], 2.0)["reason"]


def test_two_conceded_steps_stay_in_time_order_when_the_LARGER_one_is_first():
    scan = _scan([(0.0, 0.0), (400.0, 30_000.0), (1000.0, 35_000.0)], span_s=1500.0)
    recs = [_ms(400), _ms(400) + 1000.0, _ms(1000), _ms(1000) + 1000.0]
    out = si.unrecorded_shift(scan, recs, 2.0)

    def says(step, sec):
        return (
            f"one recorded clock event at +{step} s persistent shift at {_at(sec)} — 2 records inside the window "
            "collapse to one, so the segment after the set decides"
        )

    assert out["reason"] == says(30, 400.0) + "; " + says(5, 1000.0), out["reason"]
    tail = " s before the recorded clock-set carry no usable absolute time"
    assert out["coverage"] == f"400{tail}; 600{tail}", out["coverage"]


def test_a_reset_that_a_push_explains_does_not_end_the_search_for_the_next():
    assert _resets((100, "read"), (200, "push"), (300, RESET), (500, RESET)) == [500.0], "a push in the span"
    assert _resets((-900, "read"), (-600, RESET), (-300, "push"), (-200, "read"), (300, RESET)) == [300.0]
    assert _resets((1001, "read"), (1100, RESET), (1200, RESET)) == [], "both after the wear"


def test_the_band_hands_the_worn_start_to_the_reset_rule(tmp_path):
    out = _rtc(tmp_path, [(0.0, "read", -0.4), (3000.0, RESET, -95.0), (3300.0, "push", None)])
    assert out["status"] == "FAIL" and "the RTC was RESET 1 time(s)" in out["reason"], out


def test_the_band_states_the_two_absences_in_full(tmp_path):
    _rtclog(tmp_path, [(60.0, "read", 0.4)])
    out = si.rtc_band(str(tmp_path), "O2Ring-S", None, None)
    assert out["reason"] == "no worn interval, so no stretch of the RTC's night could be judged"
    out = _rtc(tmp_path, [(60.0, "read", 0.4)])
    assert out["status"] == "PASS", out
    assert out["reason"] == (
        "RTC within 0.4 s of the host, drift null (no span between clear reads), read throughout — "
        "1 read(s) checked, 0 set aside within 60 s of a push"
    ), out["reason"]


def test_a_last_rtc_row_cut_at_its_event_and_a_row_of_another_event_place_nothing(tmp_path):
    """The cut row has no line end, so its event reads as a whole word and only the field count drops it.
    The other row has all its fields, so only its event drops it."""
    (tmp_path / f"{RING_BASE}_RTCLOG.csv").write_text(
        "Phone timestamp;event;rtc_offset_s\n"
        "2026-09-20T23:00:01;note;0.9\n"
        "2026-09-20T23:00:02;read;0.4\n"
        "2026-09-20T23:00:03;read"
    )
    assert [(k, v) for _t, k, v in si.rtc_events(str(tmp_path), "O2Ring-S")] == [("read", 0.4)]
