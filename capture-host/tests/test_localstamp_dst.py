# tepna-capture — tests/test_localstamp_dst.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""THE FALL-BACK NIGHT, SYNTHESISED — residue 2026-09-13-dst-fallback-splits-the-host-axis.

The box runs America/New_York; on 2026-11-01 the wall clock passes 01:00–02:00 twice. A naive
`Phone timestamp` from the second pass resolved with `fold=0` reads as the first pass, so the host
axis stepped BACKWARDS by 3600 s inside the series while the device counter marched on. Owner ruling
2026-09-21 (relayed): remedy (a) — resolve the fold locally, by continuity. These tests plant the seam
and drive each consumer through its real entry point; the plant is the −3600 s step the old parse
produces on the same rows.
"""

import os
import time
import zoneinfo
from datetime import datetime, timedelta
from pathlib import Path

import pytest

import jitterfloor
import localstamp as L
import nightqc
import writers

SEAM_NIGHT = datetime(2026, 11, 1, 0, 59, 58)  # EDT; 01:00–02:00 will repeat
DEV0_NS = 843_900_000_000_000_000  # a plausible 2000-epoch device count


@pytest.fixture
def new_york(monkeypatch):
    """The box's zone, applied to the PROCESS — `datetime.timestamp()` on a naive value reads the C
    library's zone, so `TZ` alone changes nothing until `tzset()`. Restored the same way."""
    before = os.environ.get("TZ")
    monkeypatch.setenv("TZ", "America/New_York")
    time.tzset()
    yield
    if before is None:
        monkeypatch.delenv("TZ", raising=False)
    else:
        monkeypatch.setenv("TZ", before)
    time.tzset()


@pytest.fixture
def utc(monkeypatch):
    before = os.environ.get("TZ")
    monkeypatch.setenv("TZ", "UTC")
    time.tzset()
    yield
    if before is None:
        monkeypatch.delenv("TZ", raising=False)
    else:
        monkeypatch.setenv("TZ", before)
    time.tzset()


def _night_rows(n=3610, step_s=1.0):
    """Wall-clock stamps as the WRITER emits them across the seam: after 01:59:59 EDT the next second
    is 01:00:00 EST, so the naive strings repeat. Built from real instants so the repetition is exactly
    what the OS clock produces, not a hand-written duplicate."""
    import zoneinfo
    from datetime import timezone

    z = zoneinfo.ZoneInfo("America/New_York")
    # ⚠️ Advance in UTC, then convert. Adding a timedelta to an AWARE datetime in the same zone is
    # wall-clock arithmetic and never crosses a transition — a first draft of this rig did that and
    # produced a night with no repeated hour, so the plant "did not reproduce".
    t0 = SEAM_NIGHT.replace(tzinfo=z, fold=0).astimezone(timezone.utc)
    out = []
    for i in range(n):
        inst = (t0 + timedelta(seconds=i * step_s)).astimezone(z)
        naive = inst.replace(tzinfo=None)
        out.append((naive.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3], DEV0_NS + int(i * step_s * 1e9)))
    return out


# ── the resolver itself ───────────────────────────────────────────────────────────────────────────
def test_the_old_parse_STEPS_BACKWARDS_at_the_seam_and_the_resolver_does_not(new_york):
    """THE PLANT. Same rows, two conversions."""
    rows = _night_rows()
    old = [datetime.strptime(s, "%Y-%m-%dT%H:%M:%S.%f").timestamp() * 1000.0 for s, _ in rows]
    old_deltas = [b - a for a, b in zip(old, old[1:])]
    assert min(old_deltas) == -3_599_000.0, "the seam did not reproduce: is the zone applied?"
    r = L.LocalStampResolver()
    new = [r.resolve_ms(datetime.strptime(s, "%Y-%m-%dT%H:%M:%S.%f"), dev_ms=ns / 1e6) for s, ns in rows]
    new_deltas = {round(b - a) for a, b in zip(new, new[1:])}
    assert new_deltas == {1000}, new_deltas
    # 3610 rows from 00:59:58: 2 before the hour, then 01:00:00..01:59:59 EDT (3600 ambiguous), then
    # 8 seconds of the SECOND pass (also ambiguous) — every stamp whose string falls in 01:xx
    assert r.ambiguous == 3608 and r.ambiguous_unresolved == 0


def test_the_ambiguous_count_is_the_repeated_hour_twice(new_york):
    """Both passes through 01:00–02:00 are ambiguous strings — 7200 stamps at 1 Hz — and a rig that
    only counted the second pass would be counting the wrong thing."""
    rows = _night_rows(n=3 + 7200 + 3)  # 00:59:57 .. 02:00:02
    r = L.LocalStampResolver()
    for s, ns in rows:
        r.resolve_ms(datetime.strptime(s, "%Y-%m-%dT%H:%M:%S.%f"), dev_ms=ns / 1e6)
    assert r.ambiguous == 7200 and r.ambiguous_unresolved == 0


def test_monotonicity_alone_resolves_a_continuous_series_without_a_device_stamp(new_york):
    rows = _night_rows()
    r = L.LocalStampResolver()
    new = [r.resolve_ms(datetime.strptime(s, "%Y-%m-%dT%H:%M:%S.%f")) for s, _ in rows]
    assert {round(b - a) for a, b in zip(new, new[1:])} == {1000}


def test_a_file_that_STARTS_inside_the_repeated_hour_takes_fold_0_and_says_so(new_york):
    """Nothing to compare against: the first row's fold is a choice, so it is counted, not hidden."""
    r = L.LocalStampResolver()
    dt = datetime(2026, 11, 1, 1, 30, 0)
    assert r.resolve_ms(dt) == dt.replace(fold=0).timestamp() * 1000.0
    assert r.ambiguous == 1 and r.ambiguous_unresolved == 1


def test_a_FIRST_row_WITH_a_device_stamp_inside_the_repeated_hour_is_STILL_undecidable(new_york):
    """`prev_offset_ms` starts as None (localstamp.py:63), and the guard at :74 reads BOTH operands,
    so a device stamp on the first row decides nothing. An offset that started at 0 would weigh the
    folds against a number nobody measured, and a guard that read `dev_ms` alone would raise a
    TypeError on None arithmetic (Tern row LST-1, board #11098)."""
    r = L.LocalStampResolver()
    dt = datetime(2026, 11, 1, 1, 30, 0)
    assert r.resolve_ms(dt, dev_ms=1_000_000.0) == dt.replace(fold=0).timestamp() * 1000.0
    assert r.ambiguous == 1 and r.ambiguous_unresolved == 1


def test_the_SAME_ambiguous_STAMP_resolved_TWICE_does_not_step(new_york):
    """:77 keeps the repeat on the fold the previous host stamp already took. A `>` there sends the
    second read to the other fold, and the axis steps a whole hour inside one series (LST-2)."""
    r = L.LocalStampResolver()
    dt = datetime(2026, 11, 1, 1, 30, 0)
    first = r.resolve_ms(dt)
    assert r.resolve_ms(dt) - first == 0.0


def test_an_ambiguous_stamp_MONOTONICITY_decides_counts_ambiguous_and_NOT_unresolved(new_york):
    """The two counters at :72 and :79 count different things, and a run that conflated them would
    report every repeated-hour stamp as a coin toss. Two ambiguous stamps, one undecidable. The
    step is read as well: the counts alone leave the DIRECTION of the :77 comparison unobserved,
    and a reversed one sends the second stamp an hour forward."""
    r = L.LocalStampResolver()
    first = r.resolve_ms(datetime(2026, 11, 1, 1, 30, 0))
    second = r.resolve_ms(datetime(2026, 11, 1, 1, 30, 1))
    assert second - first == 1000.0
    assert r.ambiguous == 2 and r.ambiguous_unresolved == 1


def test_a_KNOWN_offset_does_not_decide_a_row_that_carries_NO_device_stamp(new_york):
    """:74 reads `dev_ms` before the offset. Without that conjunct a row with no device number
    would do arithmetic on None, and the monotonic rule below it would never run."""
    r = L.LocalStampResolver()
    r.resolve_ms(datetime(2026, 10, 31, 23, 0, 0), dev_ms=0.0)
    dt = datetime(2026, 11, 1, 1, 30, 0)
    assert r.resolve_ms(dt) == dt.replace(fold=0).timestamp() * 1000.0


def test_device_continuity_OUTRANKS_monotonicity_across_a_gap_longer_than_the_repeat(new_york):
    """After a >1 h gap both folds are 'forward'; only the device offset can decide, and it does."""
    r = L.LocalStampResolver()
    r.resolve_ms(datetime(2026, 10, 31, 23, 0, 0), dev_ms=0.0)  # establishes the offset
    dt = datetime(2026, 11, 1, 1, 30, 0)  # second pass, 3.5 h later
    got = r.resolve_ms(dt, dev_ms=3.5 * 3600 * 1000.0)
    assert got == dt.replace(fold=1).timestamp() * 1000.0


def test_on_a_zone_without_dst_the_resolver_is_exactly_timestamp(utc):
    """The control: outside a repeated hour every rule is a no-op and nothing changes."""
    r = L.LocalStampResolver()
    for s, ns in _night_rows(n=200):
        dt = datetime.strptime(s, "%Y-%m-%dT%H:%M:%S.%f")
        assert r.resolve_ms(dt, dev_ms=ns / 1e6) == dt.timestamp() * 1000.0
    assert r.ambiguous == 0


# ── the consumers, through their real entry points ────────────────────────────────────────────────
def test_jitterfloor_parse_pmdarrival_keeps_the_host_axis_continuous_across_the_seam(new_york, tmp_path):
    p = tmp_path / "2026-11-01_PMDARRIVAL.csv"
    p.write_text(
        "Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples\n"
        + "\n".join("%s;H10;ecg;%d;%d;73" % (s, ns, ns + 500_000_000) for s, ns in _night_rows())
        + "\n"
    )
    streams = jitterfloor.parse_pmdarrival(Path(p))
    hosts = [h for h, _ in streams["H10|ecg"]]
    assert {round(b - a) for a, b in zip(hosts, hosts[1:])} == {1000}, "a −3600 s step survived into the floor"


def test_jitterfloor_resolves_each_stream_on_its_OWN_offset(new_york, tmp_path):
    """Two streams whose device counters differ by hours: one stream's offset must not decide the
    other's fold. Interleaved rows, both continuous."""
    a = _night_rows()
    b = [(s, ns + 5 * 3600 * 10**9) for s, ns in a]
    lines = []
    for (sa, na), (sb, nb) in zip(a, b):
        lines += ["%s;H10;ecg;%d;%d;73" % (sa, na, na + 1), "%s;Verity;acc;%d;%d;52" % (sb, nb, nb + 1)]
    p = tmp_path / "x_PMDARRIVAL.csv"
    p.write_text("Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples\n" + "\n".join(lines) + "\n")
    streams = jitterfloor.parse_pmdarrival(Path(p))
    for key in ("H10|ecg", "Verity|acc"):
        hosts = [h for h, _ in streams[key]]
        assert {round(b_ - a_) for a_, b_ in zip(hosts, hosts[1:])} == {1000}, key


def test_nightqc_span_walks_the_series_so_an_endpoint_inside_the_seam_is_resolved(new_york, tmp_path):
    """`rtc_drift_summary`'s span used to be `t1 − t0` from two naive endpoints; an endpoint in the
    repeated hour then read an hour early. Walking the series with the monotonicity rule fixes it."""
    p = tmp_path / "x_RTCLOG.csv"
    rows = ["2026-10-31T23:00:00.000;read;1.0;;;;"]
    # a read every 10 min up to and INTO the second pass — the last one at 01:30 EST
    for s, _ in _night_rows(n=3 + 7200 - 1800, step_s=1.0)[::600]:
        rows.append("%s;read;1.0;;;;" % s)
    p.write_text("Phone timestamp;event;offset_s;a;b;c;d\n" + "\n".join(rows) + "\n")
    r = nightqc.rtc_drift_summary(str(p))
    # 23:00 EDT → 01:30 EST is 3.5 h of real time; fold=0 on the endpoint would have said 2.5
    assert r["span_h"] == 3.5, r


# ── nightqc.arrival_quality has its OWN resolver wiring ────────────────────────────────────────────
# The two tests above drive `jitterfloor.parse_pmdarrival`. `nightqc.arrival_quality` reads the same
# sidecars through its own `folds` dict and passes its own device stamp, so neither of those defends
# this path: both lines are reachable only from here.


def _seam_csv(path, rows):
    path.write_text(
        "Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples\n"
        + "\n".join("%s;%s;%s;%d;%d;%d" % r for r in rows)
        + "\n"
    )


def test_nightqc_arrival_quality_resolves_each_stream_on_its_OWN_offset(new_york, tmp_path):
    """One resolver PER (device, meas). The state a resolver carries is the previous host−device offset,
    which is a property of one stream on one connection; shared between streams whose counters sit hours
    apart, each row's fold is then decided by the other stream's offset. Interleaved, both continuous —
    so a −3600 s step inside either axis is the plant, and it is the residue this wiring exists for."""
    a = _night_rows()
    b = [(s, ns + 5 * 3600 * 10**9) for s, ns in a]
    rows = []
    for (sa, na), (sb, nb) in zip(a, b):
        rows += [(sa, "H10", "ecg", na, na + 1, 73), (sb, "Verity", "acc", nb, nb + 1, 52)]
    _seam_csv(tmp_path / "x_PMDARRIVAL.csv", rows)
    out = {r["device"]: r for r in nightqc.arrival_quality(str(tmp_path))}
    assert set(out) == {"H10", "Verity"}, out
    # The plant is ABSOLUTE, not a step: nearly every row of `_night_rows` sits inside the repeated
    # hour, so a resolver that folds a whole stream the wrong way shifts it UNIFORMLY and leaves no
    # step behind for `worst_ms` to see. What it cannot leave alone is the offset itself.
    for dev, truth in (("H10", _truth_offset_ms(0)), ("Verity", _truth_offset_ms(5 * 3600))):
        rec = out[dev]
        assert rec["jitter"]["worst_ms"] < 10.0, (dev, rec["jitter"])
        assert abs(rec["offset"]["offset_ms"] - truth) < 5.0, (dev, truth, rec["offset"])


def _truth_offset_ms(dev_lead_s):
    """The planted host−device offset: every row's host instant is `SEAM_NIGHT + i s` by construction
    and its counter advances the same second, so the difference is a constant the fixture knows."""
    import zoneinfo

    z = zoneinfo.ZoneInfo("America/New_York")
    t0_ms = SEAM_NIGHT.replace(tzinfo=z, fold=0).timestamp() * 1000.0
    return t0_ms - nightqc._POLAR_EPOCH_MS - (DEV0_NS / 1e6 + dev_lead_s * 1000.0)


def test_nightqc_arrival_quality_keys_the_resolver_on_the_DEVICE_too_not_only_the_stream(new_york, tmp_path):
    """Two DEVICES carrying the same `meas`. Keying the resolver on the stream name alone — or on a
    constant — merges them, and then the H10's offset decides the Verity's fold and vice versa. The
    per-stream test above cannot see that: `("", meas)` still separates `ecg` from `acc`, so only a pair
    that shares a measurement name distinguishes the device half of the key. Both devices run `acc`."""
    a = _night_rows()
    b = [(s, ns + 5 * 3600 * 10**9) for s, ns in a]
    rows = []
    for (sa, na), (sb, nb) in zip(a, b):
        rows += [(sa, "H10", "acc", na, na + 1, 52), (sb, "Verity", "acc", nb, nb + 1, 52)]
    _seam_csv(tmp_path / "d_PMDARRIVAL.csv", rows)
    out = {r["device"]: r for r in nightqc.arrival_quality(str(tmp_path))}
    assert set(out) == {"H10", "Verity"}, out
    for dev, truth in (("H10", _truth_offset_ms(0)), ("Verity", _truth_offset_ms(5 * 3600))):
        assert abs(out[dev]["offset"]["offset_ms"] - truth) < 5.0, (dev, truth, out[dev]["offset"])


def test_nightqc_arrival_quality_resolves_the_repeated_hour_by_the_DEVICE_counter(new_york, tmp_path):
    """After a gap longer than the repeated hour BOTH folds are forward, so monotonicity cannot decide
    and only the device counter can. The counter is handed over as an instant in ms from the Unix epoch:
    a null one, a 2000-epoch mirror of it or a scale error puts the whole second pass an hour early."""
    import zoneinfo
    from datetime import timezone

    z = zoneinfo.ZoneInfo("America/New_York")
    t0 = datetime(2026, 11, 1, 3, 0, 0, tzinfo=timezone.utc)  # 23:00 EDT, unambiguous
    rows = []
    for phase_s in (0, int(3.5 * 3600)):  # ... then 01:30 EST, second pass
        for i in range(150):
            elapsed = phase_s + i
            naive = (t0 + timedelta(seconds=elapsed)).astimezone(z).replace(tzinfo=None)
            rows.append(
                (
                    naive.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3],
                    "H10",
                    "ecg",
                    DEV0_NS + elapsed * 10**9,
                    DEV0_NS + elapsed * 10**9 + 1,
                    73,
                )
            )
    assert rows[150][0].startswith("2026-11-01T01:30"), rows[150][0]
    _seam_csv(tmp_path / "g_PMDARRIVAL.csv", rows)
    got = nightqc.arrival_quality(str(tmp_path))[0]
    assert got["rows"] == 300, got
    assert got["jitter"]["worst_ms"] < 10.0, got["jitter"]


# ── a HOST-stamp span is a difference, so an ambiguous endpoint is an hour of error ────────────────
def _raw_host_file(path, *stamps: str, comment: bool = False):
    """A ring raw-buffer file: device clock blank, so only the host stamps state its extent."""
    path.write_text(
        ("# timebase=host-disciplined\n" if comment else "")
        + "Phone timestamp;sensor timestamp [ns];X [raw];Y [raw];Z [raw]\n"
        + "".join("%s;;1;2;3\n" % s for s in stamps)
    )


def test_file_host_span_sec_REFUSES_a_stamp_inside_the_repeated_hour(new_york, tmp_path):
    """`file_host_span_sec` reads only the first and last row — O(1) by design, because an ECG night is
    hundreds of MB — so it cannot walk the series to resolve a fold the way `rtc_drift_summary` does.
    Inside the repeated hour a naive stamp names two instants an hour apart, and this is a DIFFERENCE:
    guessing costs 3600 s, which on a 8 h night is over 12 % of the coverage the caller will publish.
    So it refuses, and the caller reports "no duration basis" rather than a number that is an hour out.
    """
    p = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261101003000_ACCRAW.txt"
    # THREE rows, so the refusal cannot come from the zero-span guard: walking past the ambiguous last
    # row would reach 00:45 and hand back a confident 900 s — a span shortened by the hour it skipped,
    # which reads as a gap that never happened. That is what must not happen.
    _raw_host_file(
        p, "2026-11-01T00:30:00.000", "2026-11-01T00:45:00.000", "2026-11-01T01:30:00.000"
    )  # 01:30 occurs TWICE
    assert nightqc.file_host_span_sec(str(p)) is None, "an ambiguous endpoint must refuse, not shorten"


def test_file_host_span_sec_answers_where_the_stamps_are_UNAMBIGUOUS(new_york, tmp_path):
    """The control, in the same zone: the refusal above is about the seam, not about the mechanism."""
    p = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261031220000_ACCRAW.txt"
    _raw_host_file(p, "2026-10-31T22:00:00.000", "2026-10-31T23:30:00.000")
    assert nightqc.file_host_span_sec(str(p)) == 5400.0


def test_file_host_span_sec_refuses_a_file_that_never_advanced(new_york, tmp_path):
    """Zero is not a duration: one row, or every row inside the same millisecond, cannot state a span."""
    p = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261031220000_ACCRAW.txt"
    _raw_host_file(p, "2026-10-31T22:00:00.000", "2026-10-31T22:00:00.000")
    assert nightqc.file_host_span_sec(str(p)) is None


def test_file_host_span_sec_walks_past_a_TORN_row_but_not_past_an_ambiguous_one(new_york, tmp_path):
    """The other half of that distinction. A partial final row — a still-open file flushed mid-line —
    has no stamp at all, and a missing endpoint is not a wrong one, so it is skipped exactly as
    `file_span_sec` skips one. Only ambiguity refuses."""
    p = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261031220000_ACCRAW.txt"
    p.write_text(
        "Phone timestamp;sensor timestamp [ns];X [raw];Y [raw];Z [raw]\n"
        "2026-10-31T22:00:00.000;;1;2;3\n"
        "2026-10-31T23:30:00.000;;1;2;3\n"
        "2026-10-31T23:3"
    )  # torn mid-write, no stamp to read
    assert nightqc.file_host_span_sec(str(p)) == 5400.0


def test_file_host_span_sec_reads_past_a_LEADING_COMMENT(new_york, tmp_path):
    """Measured on the real 2026-09-09 `_PPG2W.txt`: the ring's host-disciplined streams open with
    `# timebase=host-disciplined`, and treating that as the header made every one of them report "no
    host column" while `_PLETHA.txt`, which has no comment line, answered. The synthetic fixtures did
    not carry the comment, so only the real night showed it."""
    p = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261031220000_PPG2W.txt"
    _raw_host_file(p, "2026-10-31T22:00:00.000", "2026-10-31T23:30:00.000", comment=True)
    assert nightqc.file_host_span_sec(str(p)) == 5400.0


# ── the refusal shapes, one per way a file can fail to state a host span ───────────────────────────
# Each is a way `file_host_span_sec` returns None. They are separated because the CALLER publishes
# "no-duration-basis" for all of them, and a reader of that reason should be able to find which shape
# produced it here rather than guessing.


def test_host_span_refuses_an_empty_file(utc, tmp_path):
    """No header at all — a file created and never written to, which a killed session leaves behind."""
    p = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261031220000_ACCRAW.txt"
    p.write_text("")
    assert nightqc.file_host_span_sec(str(p)) is None


def test_host_span_refuses_a_file_that_is_ALL_comments(utc, tmp_path):
    """The comment skip is BOUNDED. Without a bound a large file of comments would be read whole just
    to conclude it cannot say, which breaks the O(1) promise this function is documented to keep."""
    p = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261031220000_ACCRAW.txt"
    p.write_text("".join("# note %d\n" % i for i in range(nightqc._HOST_SPAN_SCAN_ROWS + 20)))
    assert nightqc.file_host_span_sec(str(p)) is None


def test_host_span_refuses_when_no_row_in_reach_carries_a_stamp(utc, tmp_path):
    """Same bound on the other scan: a header, then more blank-stamp rows than it will look through."""
    p = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261031220000_ACCRAW.txt"
    p.write_text(
        "Phone timestamp;sensor timestamp [ns];X [raw];Y [raw];Z [raw]\n"
        + "".join(";;1;2;3\n" for _ in range(nightqc._HOST_SPAN_SCAN_ROWS + 20))
    )
    assert nightqc.file_host_span_sec(str(p)) is None


def test_host_span_refuses_an_ambiguous_FIRST_row(new_york, tmp_path):
    """The other endpoint. Walking forward past it would start the span an hour late instead of early —
    same 3600 s, opposite sign, equally invented."""
    p = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261101013000_ACCRAW.txt"
    _raw_host_file(p, "2026-11-01T01:30:00.000", "2026-11-01T03:00:00.000")
    assert nightqc.file_host_span_sec(str(p)) is None


def test_host_span_refuses_a_path_it_cannot_open(utc, tmp_path):
    """A directory where a file is expected — the shape a half-written night leaves, and the same
    OSError arm `file_span_sec` carries."""
    d = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261031220000_ACCRAW.txt"
    d.mkdir()
    assert nightqc.file_host_span_sec(str(d)) is None


def test_host_span_refuses_a_file_whose_stamps_RUN_BACKWARDS(utc, tmp_path):
    """An RTC step mid-file leaves every later stamp earlier than the first. There is no span to state:
    the difference would be negative, and clamping it to zero is the fabricated-measurement direction."""
    p = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261031230000_ACCRAW.txt"
    _raw_host_file(p, "2026-10-31T23:00:00.000", "2026-10-31T22:00:00.000", "2026-10-31T22:00:01.000")
    assert nightqc.file_host_span_sec(str(p)) is None


def test_host_span_skips_a_row_TRUNCATED_before_the_stamp_column(utc, tmp_path):
    """A row cut short mid-write has fewer fields than the header — no stamp to read, so it is skipped
    like any torn row rather than refusing the file."""
    p = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261031220000_ACCRAW.txt"
    p.write_text(
        "Phone timestamp;sensor timestamp [ns];X [raw];Y [raw];Z [raw]\n"
        "2026-10-31T22:00:00.000;;1;2;3\n"
        "2026-10-31T23:30:00.000;;1;2;3\n"
        "\n"
    )
    assert nightqc.file_host_span_sec(str(p)) == 5400.0


def test_host_span_takes_a_ZONED_stamp_at_its_word(utc, tmp_path):
    """Clock Contract §2 rule 2: where the input carried a real zone there is nothing to resolve, so the
    fold question does not arise and the instant is used as written. Polar Sensor Logger exports land
    here."""
    p = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261031220000_ACCRAW.txt"
    _raw_host_file(p, "2026-10-31T22:00:00.000+02:00", "2026-10-31T23:30:00.000+02:00")
    assert nightqc.file_host_span_sec(str(p)) == 5400.0


def test_host_span_does_not_depend_on_the_stamp_being_the_FIRST_column(utc, tmp_path):
    """Every header that carries `Phone timestamp` today carries it first (`ppi` carries none at all and
    is refused by the missing-column arm), so the short-row guard is unreachable through a real layout.
    It is kept rather than removed because column order is not this function's business: a header that
    moved the stamp would otherwise turn a truncated row into an IndexError inside a whole-night scan,
    which fails the report rather than the row. This is the test that says so."""
    p = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261031220000_ACCRAW.txt"
    p.write_text(
        "seq;Phone timestamp;sensor timestamp [ns];X [raw]\n"
        "1;2026-10-31T22:00:00.000;;1\n"
        "2;2026-10-31T23:30:00.000;;1\n"
        "3\n"
    )  # truncated BEFORE the stamp column
    assert nightqc.file_host_span_sec(str(p)) == 5400.0


def test_host_span_refuses_when_the_tail_window_holds_only_EARLIER_rows(utc, tmp_path):
    """The RTC-step shape at length. The tail read is the last 8 KB, so on a long file the first row is
    not in it: if the clock stepped backwards after that row, every stamp in reach is earlier than the
    start and there is no span to state. The short version of this returns at the zero-span guard
    instead, because the first row is still inside the window — which is why this one is long."""
    p = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261031230000_ACCRAW.txt"
    rows = ["2026-10-31T23:00:00.000;;1;2;3"]  # then the clock steps back an hour
    rows += ["2026-10-31T22:%02d:%02d.000;;1;2;3" % (m, s) for m in range(20) for s in range(60)]
    p.write_text("Phone timestamp;sensor timestamp [ns];X [raw];Y [raw];Z [raw]\n" + "\n".join(rows) + "\n")
    assert p.stat().st_size > (1 << 13), "the plant needs the first row OUTSIDE the tail window"
    assert nightqc.file_host_span_sec(str(p)) is None


# ─── the writer direction: CivilFrame ─────────────────────────────────────────────────────────────


def _seam_instant():
    """The instant the wall clock falls back: 2026-11-01 02:00 EDT == 01:00 EST."""
    import zoneinfo

    ny = zoneinfo.ZoneInfo("America/New_York")
    return datetime(2026, 11, 1, 1, 0, 0, tzinfo=ny, fold=1).timestamp()


def test_a_frame_anchored_before_the_seam_keeps_COUNTING_past_it(new_york):
    """🔴 The plant: `datetime.fromtimestamp` renders the post-seam instant as `01:00`, repeating an
    hour the file already wrote. The frame renders it as `02:00` — one continuous series, which is
    what `capture._now()` does for the sample streams it has to be joinable with."""
    seam = _seam_instant()
    frame = L.CivilFrame(seam - 120)
    before = frame.civil(seam - 120)
    after = frame.civil(seam + 120)
    assert before.strftime("%H:%M:%S") == "01:58:00"
    assert after.strftime("%H:%M:%S") == "02:02:00", "the frame counts on; it does not relabel"
    assert after > before, "a file that rewinds mid-night is the defect this closes"
    assert datetime.fromtimestamp(seam + 120).strftime("%H:%M:%S") == "01:02:00", (
        "the plant: the zone-following render is the one that rewinds"
    )


def test_a_frame_counts_the_rows_the_live_zone_disagreed_with(new_york):
    """`shifted_rows` is the telemetry that makes a reframed tail visible. A night that never crosses
    a transition reports 0, so the count names an event rather than a policy."""
    seam = _seam_instant()
    frame = L.CivilFrame(seam - 60)
    frame.civil(seam - 60)
    frame.civil(seam - 30)
    assert frame.shifted_rows == 0
    frame.civil(seam + 30)
    frame.civil(seam + 60)
    assert frame.shifted_rows == 2
    assert frame.telemetry() == {
        "anchor_epoch_s": seam - 60,
        # 0.0: this frame named no zone, so `offset_s` is a property of the PROCESS that read it
        # (residue 2026-12-02-localstamp-reads-the-fold-through-the-readers-zone).
        "zone_stated": 0.0,
        "offset_s": -14400.0,
        "shifted_rows": 2.0,
    }, "offset_s names the frame the file is IN, which a reader needs to recover instants"


def test_peek_renders_what_civil_renders_and_COUNTS_NOTHING(new_york):
    """🔴 A render that DECIDES is not a written row — Tern batch 44 K4 (board #11266). `radioclock.run`
    renders a row in the OPEN file's frame to find out whether the civil date rolled. A row that then
    goes to a new file, in a frame anchored on itself, never read an hour from the wall clock, so
    counting it would add one shifted row at every roll after a transition — and `shifted_rows` is read
    as "rows that are deliberately an hour off". `civil` is `peek` plus the count, so one renderer
    serves both and they cannot drift apart."""
    seam = _seam_instant()
    frame = L.CivilFrame(seam - 60)
    assert frame.peek(seam + 7200).strftime("%H:%M:%S") == "04:00:00", "the anchored offset, counting on"
    assert frame.peek(seam + 7200) == frame.peek(seam + 7200)
    assert frame.shifted_rows == 0, "two peeks past the seam, and the telemetry says nothing happened"
    assert frame.civil(seam + 7200) == frame.peek(seam + 7200), "one renderer: civil IS peek plus the count"
    assert frame.shifted_rows == 1, "the written row counts, and only it"


def test_a_frame_in_a_zone_without_DST_is_exactly_the_plain_render(utc):
    """Outside a transition the frame must be a no-op — the same bar the fold resolver is held to."""
    seam = _seam_instant()
    frame = L.CivilFrame(seam - 3600)
    for delta in (-3600.0, -1.0, 0.0, 1.0, 3600.0, 7200.0):
        assert frame.civil(seam + delta) == datetime.fromtimestamp(seam + delta)
    assert frame.telemetry() == {
        "anchor_epoch_s": seam - 3600,
        "zone_stated": 0.0,
        "offset_s": 0.0,
        "shifted_rows": 0.0,
    }


def test_a_frame_anchors_on_the_instant_it_is_GIVEN_not_on_now(new_york):
    """The run anchors on its first ROW. A frame anchored after the seam is in the later offset, and
    renders the pre-seam instant an hour BACK rather than pretending the night began twice."""
    seam = _seam_instant()
    late = L.CivilFrame(seam + 60)
    assert late.telemetry()["offset_s"] == -18000.0
    assert late.civil(seam + 60).strftime("%H:%M:%S") == "01:01:00"
    assert late.civil(seam - 60).strftime("%H:%M:%S") == "00:59:00"
    assert late.shifted_rows == 1, "the pre-seam row is the one that disagrees with THIS frame"


# ── LS1: the fold a LONG GAP leaves undecided, and the span that refuses over it ───────────────────
# The monotonicity rule reads the series' cadence: fold 0 is the smaller step, so it wins while the
# step it implies is shorter than the fold. Once the gap to fold 0 reaches the fold offset, fold 1
# implies no stranger a step, and nothing in the rule decides. `rtc_drift_summary` walks with NO
# device stamp, so it is the caller that cannot tell the difference (Tern batch 33, row LS1).

AMBIG = datetime(2026, 11, 1, 1, 30)  # inside the repeated hour: two instants, an hour apart


def test_a_fold_after_a_gap_AS_LONG_AS_THE_FOLD_is_counted_UNRESOLVED(new_york):
    r = L.LocalStampResolver()
    r.resolve_ms(datetime(2026, 10, 31, 23, 0, 0))  # 2.5 h before, nothing ambiguous
    got = r.resolve_ms(AMBIG)
    a, b = L.fold_candidates_ms(AMBIG)
    assert b - a == 3_600_000.0, "the night must really repeat an hour"
    assert r.ambiguous == 1
    assert r.ambiguous_unresolved == 1, "both folds sit a full fold away, so the rule decided nothing"
    assert got == a, "the VALUE is unchanged — fold 0 stays the choice, and the count says it was a guess"


def test_a_fold_after_a_SHORT_gap_STAYS_DECIDED(new_york):
    """The control. A dense series through the seam must NOT start reporting unresolved folds."""
    r = L.LocalStampResolver()
    # 00:55 is BEFORE the repeated hour, so it carries one instant and primes the rule cleanly.
    r.resolve_ms(datetime(2026, 11, 1, 0, 55))
    r.resolve_ms(datetime(2026, 11, 1, 1, 5))
    assert r.ambiguous == 1, "only the second stamp is ambiguous"
    assert r.ambiguous_unresolved == 0, "a 10-minute cadence still argues for fold 0"


def test_the_gap_ONE_STEP_EITHER_SIDE_of_the_fold_offset_decides_the_count(new_york):
    """The boundary itself, which separates `>=` from `>` and from `>` on a shifted gap."""
    a, _ = L.fold_candidates_ms(AMBIG)
    out = {}
    for label, gap_ms in (("one step under", 3_599_999.0), ("exactly", 3_600_000.0), ("one step over", 3_600_001.0)):
        r = L.LocalStampResolver()
        r.prev_host_ms = a - gap_ms
        r.resolve_ms(AMBIG)
        out[label] = r.ambiguous_unresolved
    assert out == {"one step under": 0, "exactly": 1, "one step over": 1}, out


# ── the mutation gate's three survivors in `resolve_ms`, which LS1 put back in its scope ──────────
# `mutate_diff` reports per FUNCTION, so widening `resolve_ms` re-exposed lines LS1 never touched.
# Each test below is the input that separates one mutant from the original (#6603, 2026-12-02).


def test_a_DEVICE_stamp_with_NO_PRIOR_OFFSET_falls_through_to_the_host_rule(new_york):
    """The offset rule needs BOTH halves: a device stamp AND a previous offset to compare it with.

    The first ambiguous row of a series carries no previous offset, so `min` has nothing to minimise
    and the host rule answers. The same holds in reverse for a row with no device stamp once an
    offset exists. Either half alone leaves `abs((h - dev_ms) - prev_offset)` with a `None` operand.
    """
    r = L.LocalStampResolver()
    r.resolve_ms(datetime(2026, 10, 31, 23, 0, 0))  # no device stamp, so no offset is learnt
    assert r.prev_offset_ms is None
    a, _ = L.fold_candidates_ms(AMBIG)
    got = r.resolve_ms(AMBIG, dev_ms=1000.0)
    assert got == a, "a device stamp alone cannot decide a fold"
    assert r.ambiguous_unresolved == 1, "the host rule ran, and it decided nothing over this gap"
    assert r.prev_offset_ms == a - 1000.0, "and the row still TEACHES the offset for the next one"
    # Now the mirror half: an offset is known and THIS row carries no device stamp.
    got2 = r.resolve_ms(datetime(2026, 11, 1, 1, 40))
    assert got2 == got + 600_000.0, "the host rule answers again, 10 minutes on"


def test_a_FOLD_THE_DEVICE_COUNTER_DECIDES_IS_NOT_COUNTED_AS_A_GUESS(new_york):
    """The counter is for guesses only. A fold the device clock decides is evidence, not a guess."""
    r = L.LocalStampResolver()
    a, b = L.fold_candidates_ms(AMBIG)
    # Prime an offset on an unambiguous row, then hand the ambiguous row the device stamp that
    # continues it. The second instant is the one whose offset matches, so fold 1 is DECIDED.
    first = r.resolve_ms(datetime(2026, 11, 1, 0, 55), dev_ms=0.0)
    got = r.resolve_ms(AMBIG, dev_ms=(b - first))
    assert got == b, "the device counter named the second pass through the hour"
    assert r.ambiguous == 1
    assert r.ambiguous_unresolved == 0, "evidence decided this fold, so nothing here is a guess"


def test_a_FOLD_LANDING_EXACTLY_ON_THE_PREVIOUS_STAMP_keeps_the_nearer_instant(new_york):
    """The boundary of the host rule's own comparison, where fold 0 EQUALS the previous stamp.

    Two readbacks of one wall-clock minute inside the repeated hour give this. Fold 0 implies a zero
    step and fold 1 implies an hour, so the nearer instant is the only answer the cadence supports.
    """
    r = L.LocalStampResolver()
    a, b = L.fold_candidates_ms(AMBIG)
    first = r.resolve_ms(AMBIG)
    assert first == a, "nothing preceded it, so fold 0 is the documented guess"
    second = r.resolve_ms(AMBIG)
    assert second == a, "an hour forward over a repeated stamp is not a step the cadence argues for"
    assert second != b
    assert r.ambiguous == 2
    assert r.ambiguous_unresolved == 1, "the second row sits ON the previous stamp, so the rule decided"


def test_TWO_FALL_BACK_NIGHTS_on_one_resolver_count_TWO_unresolved_folds(new_york):
    """The counter ACCUMULATES, because one resolver can outlive one seam.

    A resolver holds a series, and a series can cross two fall-back nights. The second night reaches
    the rule over a gap of a year, which is longer than the fold, so it is a second guess and not a
    repeat of the first. A counter that only ever reads 1 cannot tell a caller how much of its file
    rests on a guess.
    """
    r = L.LocalStampResolver()
    r.resolve_ms(datetime(2026, 10, 31, 23, 0, 0))
    r.resolve_ms(AMBIG)
    assert r.ambiguous_unresolved == 1
    r.resolve_ms(datetime(2027, 11, 7, 1, 30))  # the next US fall-back night, first Sunday in November
    assert r.ambiguous == 2, "both nights really repeat an hour"
    assert r.ambiguous_unresolved == 2, "two guesses, counted as two"


def _rtclog(path, stamps):
    rows = ["%s;read;1.0;;;;" % s for s in stamps]
    path.write_text("Phone timestamp;event;offset_s;a;b;c;d\n" + "\n".join(rows) + "\n")
    return str(path)


def test_rtc_drift_summary_REFUSES_the_span_and_NAMES_the_reason_when_a_fold_was_guessed(new_york, tmp_path):
    p = _rtclog(tmp_path / "gap_RTCLOG.csv", ["2026-11-01T00:00:00.000", "2026-11-01T01:30:00.000"])
    got = nightqc.rtc_drift_summary(p)
    assert got["span_h"] is None, "an hour nobody measured is not a span"
    assert got["span_h_reason"] == "unresolved-fold"
    # The fields that need no fold still answer: absence here is NOT contagious.
    assert got["reads"] == 2
    assert got["drift_s"] == 0.0
    assert got["first_offset_s"] == 1.0


def test_rtc_drift_summary_NAMES_NO_REASON_WHEN_THE_SPAN_ANSWERS(new_york, tmp_path):
    p = _rtclog(tmp_path / "ok_RTCLOG.csv", ["2026-10-31T22:00:00.000", "2026-10-31T23:00:00.000"])
    got = nightqc.rtc_drift_summary(p)
    assert got["span_h"] == 1.0
    assert got["span_h_reason"] is None, "a reason beside a real span would read as a refusal"


def test_rtc_drift_summary_NAMES_AN_UNPARSABLE_STAMP_APART_from_a_guessed_fold(new_york, tmp_path):
    p = _rtclog(tmp_path / "torn_RTCLOG.csv", ["2026-10-31T22:00:00.000", "not-a-stamp"])
    got = nightqc.rtc_drift_summary(p)
    assert got["span_h"] is None
    assert got["span_h_reason"] == "unparsable-stamp", "two absences, two reasons, never one borrowed"


# ─── Tern batch 48 unit K6: the frame's DATE, and the aware stamp ─────────────────────────────────


def test_a_frame_rolls_its_DATE_at_midnight_with_the_instant(new_york):
    """Every other frame test reads `%H:%M:%S`. A frame pinned to its anchor's date would pass them
    all, so this one compares whole datetimes on both sides of midnight."""
    import zoneinfo

    ny = zoneinfo.ZoneInfo("America/New_York")
    anchor = datetime(2026, 3, 7, 23, 0, 0, tzinfo=ny).timestamp()  # EST, the eve of spring-forward
    frame = L.CivilFrame(anchor)
    assert frame.civil(anchor) == datetime(2026, 3, 7, 23, 0, 0)
    assert frame.civil(anchor + 3599) == datetime(2026, 3, 7, 23, 59, 59)
    assert frame.civil(anchor + 3600) == datetime(2026, 3, 8, 0, 0, 0), "the date rolls with the instant"
    assert frame.peek(anchor + 3600) == datetime(2026, 3, 8, 0, 0, 0), "and in the uncounted render too"
    assert frame.shifted_rows == 0


def test_a_shifted_frame_rolls_its_date_at_ITS_OWN_midnight(new_york):
    """After the fall-back the frame is an hour ahead of the wall clock. Its next midnight is the
    frame's midnight: the live zone still reads 23:00 of the day before."""
    seam = _seam_instant()
    frame = L.CivilFrame(seam - 9000)  # 2026-10-31 23:30 EDT
    assert frame.civil(seam - 9000) == datetime(2026, 10, 31, 23, 30, 0)
    assert frame.civil(seam - 7200) == datetime(2026, 11, 1, 0, 0, 0)
    roll = seam + 22 * 3600  # 2026-11-02 00:00 in the EDT frame
    assert frame.civil(roll - 1) == datetime(2026, 11, 1, 23, 59, 59)
    assert frame.civil(roll) == datetime(2026, 11, 2, 0, 0, 0)
    assert datetime.fromtimestamp(roll) == datetime(2026, 11, 1, 23, 0, 0), "the control: the live zone"
    assert frame.shifted_rows == 2, "the two rows after the seam, and only those"


def test_an_AWARE_stamp_is_refused_rather_than_read_as_unambiguous(new_york):
    """An aware datetime ignores `fold`, so both candidates were equal and the stamp read as plain
    with no count. The refusal is a ValueError, which every reader treats as an unusable row."""
    import zoneinfo
    from datetime import timezone

    naive = datetime(2026, 11, 1, 1, 30, 0)
    a, b = L.fold_candidates_ms(naive)
    assert b - a == 3_600_000.0, "the control: the naive stamp names two instants"
    for zone in (timezone.utc, timezone(timedelta(hours=-4)), zoneinfo.ZoneInfo("America/New_York")):
        aware = naive.replace(tzinfo=zone)
        with pytest.raises(ValueError) as e:
            L.fold_candidates_ms(aware)
        assert str(e.value) == f"fold_candidates_ms needs a NAIVE local datetime; this one carries tzinfo={zone!r}"


def test_a_refused_stamp_leaves_the_resolver_as_it_was(new_york):
    """The refusal comes before any state moves, so the next good row resolves against the last good one."""
    from datetime import timezone

    r = L.LocalStampResolver()
    first = r.resolve_ms(datetime(2026, 11, 1, 0, 30, 0), dev_ms=1000.0)
    state = (r.prev_host_ms, r.prev_offset_ms, r.ambiguous, r.ambiguous_unresolved)
    with pytest.raises(ValueError):
        r.resolve_ms(datetime(2026, 11, 1, 1, 30, 0, tzinfo=timezone.utc), dev_ms=3_601_000.0)
    assert (r.prev_host_ms, r.prev_offset_ms, r.ambiguous, r.ambiguous_unresolved) == state
    assert r.resolve_ms(datetime(2026, 11, 1, 0, 30, 1), dev_ms=2000.0) == first + 1000.0


def test_the_span_reader_still_takes_an_aware_stamp_at_its_own_instant(new_york, tmp_path):
    """`_host_ms_at` reads the instant of a zoned stamp itself, so the guard never reaches it."""
    assert nightqc._host_ms_at("2026-11-01T01:30:00.000-04:00;;1", 0) == (1793511000000.0, False)
    assert nightqc._host_ms_at("2026-11-01T01:30:00.000;;1", 0) == (None, True)


# ── the spring-forward label — row 2026-12-02-a-spring-forward-label-counts-as-an-ambiguous-stamp ──
#
# On 2026-03-08 the New York clock steps 01:59:59 straight to 03:00:00, so every 02:xx label names NO
# instant. `fold_candidates_ms` still answers two epochs 3600 s apart, so the resolver counted such a
# label in `ambiguous` — defined as "stamps that had two candidate instants". The instant it chose was
# right and the count was wrong. These tests pin the counts apart, and they pin the instant.

GAP_LABEL = datetime(2026, 3, 8, 2, 30, 0)  # 02:xx never happens: the clock jumps 02:00 -> 03:00


def test_a_spring_forward_label_reads_its_before_offset_candidate_LATER(new_york):
    """The discriminator, measured and not assumed. A gap label answers a > b, because `fold=0` means
    the offset BEFORE the jump. The repeated hour answers a < b, because its first pass is earlier.
    Every count below rests on this one fact, so it stands as its own test."""
    gap_a, gap_b = L.fold_candidates_ms(GAP_LABEL)
    rep_a, rep_b = L.fold_candidates_ms(datetime(2026, 11, 1, 1, 30, 0))
    plain_a, plain_b = L.fold_candidates_ms(datetime(2026, 6, 1, 12, 0, 0))
    assert gap_a - gap_b == 3_600_000.0
    assert rep_a - rep_b == -3_600_000.0
    assert plain_a == plain_b, "an ordinary label has one instant, and no seam branch may read it"


def test_a_spring_forward_label_counts_as_a_gap_label_and_never_as_ambiguous(new_york):
    r = L.LocalStampResolver()
    r.resolve_ms(datetime(2026, 3, 8, 1, 59, 59))
    r.resolve_ms(GAP_LABEL)
    assert (r.gap_labels, r.ambiguous) == (1, 0), "a label that names no instant had no two candidates"
    assert (r.gap_labels_unresolved, r.ambiguous_unresolved) == (0, 0), "monotonicity decided it"


def test_the_spring_forward_label_resolves_to_the_SAME_instant_as_before_the_split(new_york):
    """The repair moves a counter and no stamp. Monotonicity takes the before-offset candidate, which
    is what it took while the label counted as ambiguous."""
    r = L.LocalStampResolver()
    r.resolve_ms(datetime(2026, 3, 8, 1, 59, 59))
    assert r.resolve_ms(GAP_LABEL) == L.fold_candidates_ms(GAP_LABEL)[0]


def test_a_file_that_STARTS_on_a_spring_forward_label_counts_its_own_unresolved(new_york):
    """`ambiguous_unresolved` is a SUBSET of `ambiguous` by its own comment. A gap label that nothing
    could decide must land outside it, or the subset relation stops holding."""
    r = L.LocalStampResolver()
    assert r.resolve_ms(GAP_LABEL) == L.fold_candidates_ms(GAP_LABEL)[0]
    assert (r.gap_labels, r.gap_labels_unresolved) == (1, 1)
    assert (r.ambiguous, r.ambiguous_unresolved) == (0, 0)


def test_a_device_stamp_decides_a_spring_forward_label_and_counts_it_once(new_york):
    """Rule 1 reads the candidates and not the kind of seam, so the device arm counts a gap label the
    same way. The before-offset candidate is the one that keeps `host - device` where it was."""
    r = L.LocalStampResolver()
    first = r.resolve_ms(datetime(2026, 3, 8, 1, 59, 58), dev_ms=0.0)
    want = L.fold_candidates_ms(GAP_LABEL)[0]
    assert r.resolve_ms(GAP_LABEL, dev_ms=want - first) == want
    assert (r.gap_labels, r.gap_labels_unresolved, r.ambiguous) == (1, 0, 0)


def test_the_repeated_hour_still_counts_as_ambiguous_with_no_gap_label(new_york):
    """The control. A discriminator that called every seam a gap would pass every test above."""
    r = L.LocalStampResolver()
    r.resolve_ms(datetime(2026, 11, 1, 0, 59, 59))
    r.resolve_ms(datetime(2026, 11, 1, 1, 30, 0))
    r.resolve_ms(datetime(2026, 11, 1, 1, 30, 1))
    assert (r.ambiguous, r.gap_labels) == (2, 0)
    assert (r.ambiguous_unresolved, r.gap_labels_unresolved) == (0, 0)


def test_three_gap_labels_in_one_hour_ACCUMULATE(new_york):
    """`gap_labels` is a running total, and a file can hold many 02:xx rows. Mutant
    `resolve_ms__mutmut_7` writes `= 1` there, which reads 1 for every file that holds one or more.
    One 02:xx hour cannot separate `gap_labels_unresolved`, because 59 min is under the fold, so the
    cadence rule decides every row after the first."""
    r = L.LocalStampResolver()
    for minute in (5, 30, 55):
        r.resolve_ms(datetime(2026, 3, 8, 2, minute, 0))
    assert r.gap_labels == 3, "three 02:xx rows, three gap labels"
    assert (r.ambiguous, r.ambiguous_unresolved) == (0, 0)
    assert r.gap_labels_unresolved == 1, "only the first row has nothing before it"


def test_two_UNDECIDED_gap_labels_ACCUMULATE_across_two_spring_forwards(new_york):
    """`gap_labels_unresolved` is a running total too. Mutant `resolve_ms__mutmut_46` writes `= 1`
    there. One gap hour per year holds 59 min, which is under the fold, so a second UNDECIDED gap
    label needs the NEXT year's seam: the gap to the nearer candidate then far exceeds the fold, and
    nothing in the cadence rule decides. The series is artificial and the arithmetic is not — a
    resolver lives as long as its stream."""
    r = L.LocalStampResolver()
    first = r.resolve_ms(datetime(2026, 3, 8, 2, 30, 0))
    assert first == L.fold_candidates_ms(datetime(2026, 3, 8, 2, 30, 0))[0]
    second = r.resolve_ms(datetime(2027, 3, 14, 2, 30, 0))
    assert second == L.fold_candidates_ms(datetime(2027, 3, 14, 2, 30, 0))[0]
    assert (r.gap_labels, r.gap_labels_unresolved) == (2, 2)
    assert (r.ambiguous, r.ambiguous_unresolved) == (0, 0)


# ══ THE READER'S OWN ZONE ══════════════════════════════════════════════════════════════════════════
# Residue 2026-12-02-localstamp-reads-the-fold-through-the-readers-zone. EVERY test above this line
# runs under `new_york`, and that is the defect rather than a coincidence: `.timestamp()` on a naive
# value reads the PROCESS zone, so the whole module was only ever exercised where the reader's zone
# happened to be the capture zone. `check.sh` launches the suite with no `TZ` at all, so it runs in
# the box's zone; CI runs UTC. Measured on `2026-11-01 01:30` before the fix — the two fold candidates
# sit 3 600 000 ms apart under `America/New_York` and 0 ms apart under both `UTC` and `Europe/Prague`,
# so off the box the guard reported "unambiguous" about a question it could not ask.
#
# These tests state the capture zone instead, and each one runs in BOTH process zones.

NY = "America/New_York"


@pytest.fixture
def capture_tz(monkeypatch):
    """Name the capture zone the way a deployed reader would: one environment variable, read by
    `localstamp.capture_zone`. No `tzset()` here, and that is the point — `ZoneInfo` never touches the
    process zone, so stating the zone is what makes the answer independent of the reader."""
    monkeypatch.setenv("TEPNA_CAPTURE_TZ", NY)


def test_capture_zone_is_NONE_when_nothing_names_it(monkeypatch):
    """The default every reader has today, and the one the suite itself runs under. `None` keeps the
    pre-fix behaviour, so landing this changes no deployed answer until the box names its zone."""
    monkeypatch.delenv("TEPNA_CAPTURE_TZ", raising=False)
    assert L.capture_zone() is None


def test_capture_zone_reads_a_BLANK_variable_as_UNSET(monkeypatch):
    """A unit file that writes `TEPNA_CAPTURE_TZ=` has named no zone. `ZoneInfo("")` raises, so
    without the strip a blank value would take down every reader instead of falling back."""
    monkeypatch.setenv("TEPNA_CAPTURE_TZ", "   ")
    assert L.capture_zone() is None


def test_capture_zone_RAISES_on_a_zone_it_cannot_load(monkeypatch):
    """Loud, never silent. A reader configured with a zone it cannot load believes it states the
    capture zone and reads the PROCESS zone — the exact defect, now with a false witness in front of
    it. A startup read that raises is cheap; a night resolved against the wrong zone is not."""
    monkeypatch.setenv("TEPNA_CAPTURE_TZ", "Mars/Olympus_Mons")
    with pytest.raises(zoneinfo.ZoneInfoNotFoundError):
        L.capture_zone()


def test_capture_zone_returns_the_zone_it_was_given(capture_tz):
    assert str(L.capture_zone()) == NY


@pytest.mark.parametrize("process_zone", ["new_york", "utc"])
def test_a_STATED_zone_gives_the_SAME_two_candidates_in_EVERY_process_zone(process_zone, request):
    """The Clock Contract's own verification item: an identical clock under a changed `TZ`. The
    fall-back label names two instants 3 600 000 ms apart, and a stated zone says so whether the
    reader sits on the box or in UTC. The absolute value is pinned, not just the difference — a
    reader that agreed on the GAP and disagreed on the instant would still misplace the night."""
    request.getfixturevalue(process_zone)
    a, b = L.fold_candidates_ms(datetime(2026, 11, 1, 1, 30, 0), zone=zoneinfo.ZoneInfo(NY))
    assert a == 1793511000000.0, "the EDT instant, read the same by every reader"
    assert b - a == 3600000.0


def test_an_UNSTATED_zone_reads_the_READERS_zone_and_sees_no_seam(utc):
    """The fallback, pinned so a later reader knows it is deliberate rather than overlooked. In UTC
    the two candidates for a New York fall-back label are EQUAL, so nothing downstream can refuse.
    `unzoned` below is what keeps that visible instead of silent."""
    a, b = L.fold_candidates_ms(datetime(2026, 11, 1, 1, 30, 0))
    assert a == b


@pytest.mark.parametrize("process_zone", ["new_york", "utc"])
def test_the_resolver_COUNTS_every_stamp_it_answered_with_no_stated_zone(process_zone, request):
    """`unzoned` counts answers, not seams, and it is counted before the work rather than inside a
    branch. A reader of `ambiguous` needs it: with no stated zone a 0 means "this reader saw no
    seam", and it says nothing at all about the series."""
    request.getfixturevalue(process_zone)
    r = L.LocalStampResolver()
    for minute in (29, 30, 31):
        r.resolve_ms(datetime(2026, 11, 1, 1, minute, 0))
    t = r.telemetry()
    assert (t["zone_stated"], t["unzoned"]) == (0.0, 3.0)


@pytest.mark.parametrize("process_zone", ["new_york", "utc"])
def test_a_ZONED_resolver_walks_the_fall_back_hour_IDENTICALLY_in_both_zones(process_zone, request):
    """One resolver, two process zones, one set of instants. Three 01:xx rows on the fall-back night
    are all ambiguous, and only the first has nothing before it to decide with. The instants are
    pinned absolutely, so a zone that shifted them all by an hour together would still fail."""
    request.getfixturevalue(process_zone)
    r = L.LocalStampResolver(zoneinfo.ZoneInfo(NY))
    walked = [r.resolve_ms(datetime(2026, 11, 1, 1, minute, 0)) for minute in (29, 30, 31)]
    assert walked == [1793510940000.0, 1793511000000.0, 1793511060000.0]
    t = r.telemetry()
    assert (t["zone_stated"], t["unzoned"]) == (1.0, 0.0)
    assert (t["ambiguous"], t["ambiguous_unresolved"]) == (3.0, 1.0)
    assert (t["gap_labels"], t["gap_labels_unresolved"]) == (0.0, 0.0)


@pytest.mark.parametrize("process_zone", ["new_york", "utc"])
def test_the_WRITER_direction_anchors_its_frame_in_the_STATED_zone(process_zone, request):
    """`CivilFrame` is the same defect pointing the other way: `_utcoffset_at` read the process zone,
    so a reader elsewhere computed a frame the capture box never used. With the zone stated the
    anchor offset is EDT in both process zones, the row two hours later is still rendered in that
    offset rather than repeating 01:30, and `shifted_rows` says the live zone had moved under it."""
    request.getfixturevalue(process_zone)
    z = zoneinfo.ZoneInfo(NY)
    anchor = 1793511000.0  # 01:30 EDT, inside the repeated hour
    assert L._utcoffset_at(anchor, z) == timedelta(hours=-4)
    assert L._utcoffset_at(anchor + 7200, z) == timedelta(hours=-5)
    f = L.CivilFrame(anchor, z)
    assert f.telemetry()["zone_stated"] == 1.0
    assert f.telemetry()["offset_s"] == -14400.0
    assert f.civil(anchor + 7200) == datetime(2026, 11, 1, 3, 30, 0)
    assert f.telemetry()["shifted_rows"] == 1.0


def test_an_UNSTATED_frame_zone_is_reported_as_unstated(utc):
    """`offset_s` without a stated zone is a property of the PROCESS, not of the file, so two readers
    can publish different frames for one anchor. The field says which kind of number it is."""
    f = L.CivilFrame(1793511000.0)
    assert f.telemetry()["zone_stated"] == 0.0
    assert f.telemetry()["offset_s"] == 0.0, "UTC reader, so no offset at all"


def test_file_host_span_sec_REFUSES_the_repeated_hour_OFF_the_capture_box(utc, capture_tz, tmp_path):
    """The defect's visible consequence, and the test the fix exists for. This is the same file as
    `test_file_host_span_sec_REFUSES_a_stamp_inside_the_repeated_hour`, read by a process in UTC.
    Before the fix it returned a confident 3600.0 — the span shortened by exactly the hour it could
    not see. With the capture zone named it refuses, in UTC, as it always did on the box."""
    p = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261101003000_ACCRAW.txt"
    _raw_host_file(p, "2026-11-01T00:30:00.000", "2026-11-01T00:45:00.000", "2026-11-01T01:30:00.000")
    assert nightqc.file_host_span_sec(str(p)) is None


def test_file_host_span_sec_still_ANSWERS_off_the_box_where_there_is_no_seam(utc, capture_tz, tmp_path):
    """The control for the test above: naming the zone refuses a seam, and it refuses nothing else."""
    p = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261031220000_ACCRAW.txt"
    _raw_host_file(p, "2026-10-31T22:00:00.000", "2026-10-31T23:30:00.000")
    assert nightqc.file_host_span_sec(str(p)) == 5400.0


# ── THE TAIL READ, THE DECODE AND THE ZONE EVERY SITE ASKS FOR ───────────────────────────────────
# PR #6980 put `file_host_span_sec`, `_host_ms_at`, `fold_candidates_ms`, `_utcoffset_at` and both
# `__init__` bodies in the diff-scoped mutation gate's scope, and it reported 26 survivors over them.
# Thirteen of the 26 were rewritten out of existence (a dead sentinel, a ternary whose two arms are
# the same call, two line-level strips that no reader can observe, and a hoisted tail budget). The
# tests below are the other thirteen: each one is a value the mutant cannot produce.

HEADER = "Phone timestamp;sensor timestamp [ns];X [raw];Y [raw];Z [raw]\n"
ROW = "%s;;1;2;3\n"


def test_file_host_span_sec_reads_a_line_of_only_SPACES_as_a_blank_line(new_york, tmp_path):
    """A line of spaces is a BLANK line, not the header. Reading it as the header made the file
    report "no host column" and refuse — the same failure the leading-comment test records, one
    character apart. `strip()` and not `rstrip("\\r\\n")` is what reads it as blank."""
    p = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261031220000_ACCRAW.txt"
    p.write_text("   \n" + HEADER + ROW % "2026-10-31T22:00:00.000" + ROW % "2026-10-31T23:30:00.000")
    assert nightqc.file_host_span_sec(str(p)) == 5400.0


def test_file_host_span_sec_survives_INVALID_UTF8_in_the_header(new_york, tmp_path):
    """`decode("utf-8", "replace")` and not the strict default. A torn flush can leave a byte that is
    no character, and the strict decode raises `UnicodeDecodeError` — which the `except OSError`
    around the read does not catch, so the caller gets an exception where it asked for a span."""
    p = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261031220000_ACCRAW.txt"
    p.write_bytes(
        b"Phone timestamp;sensor timestamp [ns];X \xff[raw];Y [raw];Z [raw]\n"
        + (ROW % "2026-10-31T22:00:00.000").encode()
        + (ROW % "2026-10-31T23:30:00.000").encode()
    )
    assert nightqc.file_host_span_sec(str(p)) == 5400.0


def test_file_host_span_sec_survives_INVALID_UTF8_in_the_FIRST_row(new_york, tmp_path):
    """The same byte in the row the first-stamp scan reads."""
    p = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261031220000_ACCRAW.txt"
    p.write_bytes(HEADER.encode() + b"2026-10-31T22:00:00.000;;1;2;\xff\n" + (ROW % "2026-10-31T23:30:00.000").encode())
    assert nightqc.file_host_span_sec(str(p)) == 5400.0


def test_file_host_span_sec_survives_INVALID_UTF8_in_the_TAIL(new_york, tmp_path):
    """And in a row only the TAIL read reaches. The first-stamp scan stops at row 1, so the byte in
    row 2 is decoded by the tail read alone — a different call with the same argument."""
    p = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261031220000_ACCRAW.txt"
    p.write_bytes(HEADER.encode() + (ROW % "2026-10-31T22:00:00.000").encode() + b"2026-10-31T23:30:00.000;;1;2;\xff\n")
    assert nightqc.file_host_span_sec(str(p)) == 5400.0


def test_file_host_span_sec_reads_only_the_TAIL_BUDGET_from_the_end(new_york, tmp_path):
    """The O(1) promise, stated as a value. The last usable row sits BEFORE the tail budget, so the
    only rows this reads carry no stamp and the file cannot state its extent. A reader that walked
    back further would answer 5400.0 — and would read an ECG night whole to do it."""
    p = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261031220000_ACCRAW.txt"
    junk = "x;x;x;x;x\n" * 1200  # 12 000 bytes, no parseable stamp, well past the 8 KiB budget
    p.write_text(HEADER + ROW % "2026-10-31T22:00:00.000" + ROW % "2026-10-31T23:30:00.000" + junk)
    assert len(junk) > nightqc._HOST_SPAN_TAIL_BYTES, "the junk must OUTLAST the budget"
    assert nightqc.file_host_span_sec(str(p)) is None


def test_file_host_span_sec_keeps_the_row_the_budget_lands_ON(new_york, tmp_path):
    """The budget steps back EXACTLY `_HOST_SPAN_TAIL_BYTES`, so the row that begins at that offset is
    whole. One byte later and its first character is gone, `fromisoformat` refuses it, and the only
    stamp in the window is lost — a 5400 s span read as no span at all."""
    p = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261031220000_ACCRAW.txt"
    last = (ROW % "2026-10-31T23:30:00.000").encode()
    junk = b"x" * (nightqc._HOST_SPAN_TAIL_BYTES - len(last) - 1) + b"\n"
    body = HEADER.encode() + (ROW % "2026-10-31T22:00:00.000").encode()
    p.write_bytes(body + last + junk)
    assert p.stat().st_size - nightqc._HOST_SPAN_TAIL_BYTES == len(body), "the row must start AT the budget"
    assert nightqc.file_host_span_sec(str(p)) == 5400.0


def test_file_host_span_sec_refuses_a_tail_whose_LAST_row_repeats_the_first(new_york, tmp_path):
    """The last row is the endpoint, even when an earlier row is later. A file whose stamps go
    backwards has no span to state: walking past the repeated endpoint to the larger row would
    publish 5400 s for a file that ended where it began. Zero is not a duration, so this refuses."""
    p = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261031220000_ACCRAW.txt"
    p.write_text(
        HEADER + ROW % "2026-10-31T22:00:00.000" + ROW % "2026-10-31T23:30:00.000" + ROW % "2026-10-31T22:00:00.000"
    )
    assert nightqc.file_host_span_sec(str(p)) is None


def test_file_host_span_sec_answers_a_SUB_SECOND_span(new_york, tmp_path):
    """Zero refuses and anything above it answers, so the floor is zero and not one second. A 500 ms
    buffer is a real extent, and reporting it as absent would read as a file that never advanced."""
    p = tmp_path / "Wellue_O2Ring-S_S8AW2100_20261031220000_ACCRAW.txt"
    p.write_text(HEADER + ROW % "2026-10-31T22:00:00.000" + ROW % "2026-10-31T22:00:00.500")
    assert nightqc.file_host_span_sec(str(p)) == 0.5


def test_fold_candidates_ms_forces_FOLD_0_on_the_first_candidate(utc):
    """The pair is (first pass, second pass) by construction, and the caller's `a == b` test for
    ambiguity depends on it. A `dt` that already carries `fold=1` — which `datetime.fromisoformat`
    never produces but `replace` and `combine` do — would otherwise answer the second pass TWICE,
    and a stamp naming two instants would read as unambiguous."""
    ny = zoneinfo.ZoneInfo(NY)
    a, b = L.fold_candidates_ms(datetime(2026, 11, 1, 1, 30, fold=1), zone=ny)
    assert b - a == 3_600_000.0, "the two passes are an hour apart"
    assert a == datetime(2026, 11, 1, 1, 30, fold=0, tzinfo=ny).timestamp() * 1000.0


def test_LocalStampResolver_asks_for_the_CAPTURE_zone_when_none_is_named(utc, capture_tz):
    """`None` means ASK. Every construction site in the repo writes `LocalStampResolver()`, so the
    deployment names the zone once; a resolver that kept `None` would read the READER's zone, and in
    UTC the repeated hour is not repeated at all. The stamp below names two instants on the box."""
    r = L.LocalStampResolver()
    r.resolve_ms(datetime(2026, 11, 1, 1, 30))
    assert r.ambiguous == 1, "the capture zone makes this stamp ambiguous; UTC does not"
    assert r.unzoned == 0, "a zone was stated, so nothing was resolved without one"


def test_CivilFrame_asks_for_the_CAPTURE_zone_when_none_is_named(utc, capture_tz):
    """The same reading on the writer side. A frame that kept `None` would anchor on the reader's
    offset, and `zone_stated` — which tells a reader whether `offset_s` describes the FILE — would
    say so while the attribute it reports on was never asked for."""
    anchor = datetime(2026, 10, 31, 22, 0, tzinfo=zoneinfo.ZoneInfo(NY)).timestamp()
    t = L.CivilFrame(anchor).telemetry()
    assert t["zone_stated"] == 1.0
    assert t["offset_s"] == -14400.0, "EDT, the capture zone's offset — not the reader's 0"


def test_CivilFrame_civil_counts_a_shift_against_the_FRAMES_own_zone(utc):
    """`shifted_rows` counts rows rendered while the live zone disagreed with the frame, so the
    comparison must read the FRAME's zone. A frame anchored at a zero offset read through the
    reader's zone — also zero here — would see agreement at every instant and count nothing, which
    reports a night that crossed a transition as a night that did not."""
    london = zoneinfo.ZoneInfo("Europe/London")
    anchor = datetime(2026, 1, 15, 12, 0, tzinfo=london).timestamp()
    frame = L.CivilFrame(anchor, zone=london)
    assert frame.telemetry()["offset_s"] == 0.0, "GMT in January, the same offset the reader is in"
    frame.civil(anchor)
    assert frame.shifted_rows == 0, "the anchor agrees with itself"
    frame.civil(datetime(2026, 7, 15, 12, 0, tzinfo=london).timestamp())
    assert frame.shifted_rows == 1, "BST is an hour from the frame; the reader's zone is not"


# ── THE WRITER'S OWN OFFSET OUTRANKS EVERY RULE ───────────────────────────────────────────────────
# Residue 2026-12-02-localstamp-reads-the-fold-through-the-readers-zone. The three rules above resolve
# an AMBIGUOUS label. They cannot touch the error below, because the label is not ambiguous:
# `capture._now()` ABSORBS the relabel to protect an open recording, so a run that opened in EDT keeps
# writing EDT labels past 02:00 -- and a reader that maps those labels through the zone reads the whole
# tail an hour late, with no candidate pair and nothing to count. `writers.append_start` records the
# offset at the open, and that record is the only thing that can say which offset a label was drawn in.
ABSORBED_OFFSET_EAST = -14400  # the run opened in EDT, and every row it wrote stayed there


def _absorbed_rows(n=4000, step_s=1.0):
    """Stamps as the real writer lays them down ACROSS the seam -- no hour repeats.

    `_night_rows` builds the ZONE-FOLLOWING shape, where the labels repeat because they come from real
    instants. This builder is the shape the box actually produces: plain civil arithmetic from the
    opening label, which is what absorption leaves behind (`capture.py` §A1 rule 1). The two fixtures
    plant DIFFERENT defects, and a reader of one must not read the other's rows in it."""
    out = []
    for i in range(n):
        naive = SEAM_NIGHT + timedelta(seconds=i * step_s)
        out.append((naive.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3], DEV0_NS + int(i * step_s * 1e9)))
    return out


def _starts(night_dir, *offsets_east):
    """The `STARTS.csv` a night's runs would have left, one row per open.

    The header comes FROM `writers._STARTS_HEADER` rather than retyped: the column was APPENDED at the
    tail in 2026-10-05, so a fixture carrying its own copy would keep passing while the real reader
    addressed a different name. `None` writes the BLANK the writer leaves when it could not determine
    the zone, which is not 0."""
    rows = [
        "2026-10-31T23:00:00.000;%d;abc1234;0;hci0;%s" % (100 + i, "" if o is None else int(o))
        for i, o in enumerate(offsets_east)
    ]
    (Path(night_dir) / writers.STARTS_NAME).write_text(writers._STARTS_HEADER + "\n".join(rows) + "\n")


def _under(monkeypatch, tz, fn):
    """Run `fn` with the PROCESS zone set, and hand the zone back whatever `fn` does."""
    before = os.environ.get("TZ")
    monkeypatch.setenv("TZ", tz)
    time.tzset()
    try:
        return fn()
    finally:
        if before is None:
            monkeypatch.delenv("TZ", raising=False)
        else:
            monkeypatch.setenv("TZ", before)
        time.tzset()


def _steps_ms(series):
    return [round(b - a, 3) for a, b in zip(series, series[1:])]


def test_an_ABSORBED_tail_reads_an_HOUR_LATE_and_NO_COUNTER_FLAGS_IT(new_york):
    """THE PLANT, and it is not a fold. Same rows, two conversions, in the CAPTURE zone itself.

    Every label from 02:00 on is unambiguous, so both candidates agree and the resolver reports no
    ambiguity at all. The answer is still an hour late, because the writer drew those labels in the
    offset it opened in. This is the error the three rules are structurally unable to see."""
    rows = _absorbed_rows(n=4000)
    stated = L.LocalStampResolver(offset_sec=-ABSORBED_OFFSET_EAST)
    bare = L.LocalStampResolver()
    a = [stated.resolve_ms(datetime.fromisoformat(s)) for s, _ in rows]
    b = [bare.resolve_ms(datetime.fromisoformat(s)) for s, _ in rows]
    assert set(_steps_ms(a)) == {1000.0}, "the writer's offset keeps the series on its own cadence"
    assert 3601000.0 in _steps_ms(b), "the plant: one 1 s gap reads as an hour and a second"
    assert b[-1] - a[-1] == 3600000.0, "and the whole tail stays an hour late"
    # 🔴 THE TELEMETRY SAYS NOTHING. `ambiguous` counts the 01:xx labels, which the monotonicity rule
    # got RIGHT, and `ambiguous_unresolved` counts the guesses, of which there are none. A reader
    # watching those two counters sees a clean night.
    tel = bare.telemetry()
    assert tel["ambiguous_unresolved"] == 0.0 and tel["gap_labels"] == 0.0, tel
    assert tel["recorded"] == 0.0 and tel["offset_stated"] == 0.0, tel


def test_the_RECORDED_offset_answers_the_SAME_in_every_READER_zone(monkeypatch):
    """The row's defect, stated as the test it fails. One night, three readers, one answer."""
    rows = _absorbed_rows(n=60)

    def _stated():
        r = L.LocalStampResolver(offset_sec=-ABSORBED_OFFSET_EAST)
        return [r.resolve_ms(datetime.fromisoformat(s)) for s, _ in rows]

    def _bare():
        r = L.LocalStampResolver()
        return [r.resolve_ms(datetime.fromisoformat(s)) for s, _ in rows]

    zones = ("America/New_York", "UTC", "Europe/Prague")
    stated = [_under(monkeypatch, z, _stated) for z in zones]
    assert stated[0] == stated[1] == stated[2], "a stated offset makes the reader's zone irrelevant"
    # ANTI-VACUITY. Without it the three readers disagree, so the equality above is a property of the
    # offset and not of this fixture.
    bare = [_under(monkeypatch, z, _bare) for z in zones]
    assert len({tuple(x) for x in bare}) == 3, "three readers, three answers -- that is the residue"


def test_the_TELEMETRY_names_the_WRITER_as_the_decider(new_york):
    rows = _absorbed_rows(n=12)
    r = L.LocalStampResolver(offset_sec=-ABSORBED_OFFSET_EAST)
    for s, ns in rows:
        r.resolve_ms(datetime.fromisoformat(s), dev_ms=DEV0_NS / 1e6)
    tel = r.telemetry()
    assert tel["offset_stated"] == 1.0 and tel["recorded"] == float(len(rows))
    # Every counter this module owns stays 0, and `offset_stated` is what tells a reader those zeroes
    # mean "no rule ran" rather than "the series crossed no seam".
    assert tel["unzoned"] == 0.0 and tel["ambiguous"] == 0.0 and tel["gap_labels"] == 0.0, tel


def test_floating_ms_reads_the_COMPONENTS_AS_WRITTEN_and_REFUSES_an_AWARE_value(new_york):
    import calendar

    dt = datetime(2026, 11, 1, 1, 30, 0, 250000)
    # The independent formula, not the implementation's: components read as if UTC (Clock Contract 1).
    assert L.floating_ms(dt) == calendar.timegm(dt.timetuple()) * 1000.0 + 250.0
    with pytest.raises(ValueError, match="NAIVE"):
        L.floating_ms(dt.replace(tzinfo=zoneinfo.ZoneInfo("America/New_York")))


def test_nightqc_arrival_quality_reads_the_offset_the_WRITER_RECORDED(new_york, tmp_path):
    """The production reader, through its real entry point, with the plant beside it."""
    rows = [(s, "H10", "ECG", ns, ns, 1) for s, ns in _absorbed_rows(n=4000)]
    _seam_csv(tmp_path / "h10_20261031230000_PMDARRIVAL.csv", rows)
    _starts(tmp_path, ABSORBED_OFFSET_EAST)
    got = nightqc.arrival_quality(str(tmp_path))[0]
    assert got["jitter"]["worst_ms"] < 10.0, got["jitter"]
    # THE PLANT: the same rows, with the record taken away.
    (tmp_path / writers.STARTS_NAME).unlink()
    bare = nightqc.arrival_quality(str(tmp_path))[0]
    assert bare["jitter"]["worst_ms"] > 3_000_000.0, bare["jitter"]


def test_nightqc_arrival_quality_FALLS_BACK_when_the_nights_runs_recorded_DIFFERENT_offsets(new_york, tmp_path):
    """§∅ A DISCONTINUITY REFUSES. A night whose runs opened at two offsets has no single answer, so
    `recorded_writer_offset` returns None and the three rules stay the fallback they were built to be.
    The reading is then the old one -- which is the honest outcome, not a repaired one."""
    rows = [(s, "H10", "ECG", ns, ns, 1) for s, ns in _absorbed_rows(n=4000)]
    _seam_csv(tmp_path / "h10_20261031230000_PMDARRIVAL.csv", rows)
    _starts(tmp_path, ABSORBED_OFFSET_EAST, -18000)
    got = nightqc.arrival_quality(str(tmp_path))[0]
    assert got["jitter"]["worst_ms"] > 3_000_000.0, got["jitter"]
    # A BLANK is not 0 either: a run that could not determine its zone recorded nothing.
    _starts(tmp_path, None)
    assert nightqc.arrival_quality(str(tmp_path))[0]["jitter"]["worst_ms"] > 3_000_000.0


def test_rtc_drift_summary_SPAN_ANSWERS_when_the_writer_RECORDED_its_offset(new_york, tmp_path):
    """The same two readbacks the guessed-fold test uses. With the record in place no fold is guessed,
    so the span the sibling test refuses is MEASURED here -- 00:00 and 01:30, both EDT."""
    p = _rtclog(tmp_path / "gap_RTCLOG.csv", ["2026-11-01T00:00:00.000", "2026-11-01T01:30:00.000"])
    _starts(tmp_path, ABSORBED_OFFSET_EAST)
    got = nightqc.rtc_drift_summary(p)
    assert got["span_h"] == 1.5, got
    assert got["span_h_reason"] is None, "nothing was guessed, so nothing is refused"


def test_jitterfloor_parse_pmdarrival_publishes_the_WRITERS_instants(new_york, tmp_path):
    """`night_floor` publishes half-IQR and median statistics, and one 3600 s step moves neither. So
    the fix here is about the HOST INSTANTS this parser hands out, which its own callers consume."""
    rows = [(s, "H10", "ECG", ns, ns, 1) for s, ns in _absorbed_rows(n=4000)]
    csv = tmp_path / "h10_20261031230000_PMDARRIVAL.csv"
    _seam_csv(csv, rows)
    stated = jitterfloor.parse_pmdarrival(csv, offset_sec=-ABSORBED_OFFSET_EAST)["H10|ECG"]
    bare = jitterfloor.parse_pmdarrival(csv)["H10|ECG"]
    assert set(_steps_ms([h for h, _ in stated])) == {1000.0}
    assert 3601000.0 in _steps_ms([h for h, _ in bare]), "the plant"


def test_jitterfloor_night_floor_HANDS_the_recorded_offset_to_every_sidecar(new_york, tmp_path, monkeypatch):
    """Asserted on the CALL LIST, not on the floor: the floor does not move, so a return-value
    assertion here would pass with the offset dropped on the way in."""
    for name in ("h10_20261031230000", "verity_20261031230000"):
        _seam_csv(
            tmp_path / ("%s_PMDARRIVAL.csv" % name), [(s, "H10", "ECG", ns, ns, 1) for s, ns in _absorbed_rows(n=200)]
        )
    _starts(tmp_path, ABSORBED_OFFSET_EAST)
    seen = []
    real = jitterfloor.parse_pmdarrival

    def spy(path, *, offset_sec=None, zone=None):
        # THE ZONE RIDES BESIDE THE OFFSET, so this records the pair. The night here states no zone
        # name, so `zone` is None and the offset carries the seam on its own.
        seen.append((offset_sec, zone))
        return real(path, offset_sec=offset_sec, zone=zone)

    monkeypatch.setattr(jitterfloor, "parse_pmdarrival", spy)
    jitterfloor.night_floor(Path(tmp_path))
    assert seen == [(14400.0, None), (14400.0, None)], seen
    # ANTI-VACUITY: with no record the same walk passes None, so the list above is the read working.
    (tmp_path / writers.STARTS_NAME).unlink()
    seen.clear()
    jitterfloor.night_floor(Path(tmp_path))
    assert seen == [(None, None), (None, None)], seen
