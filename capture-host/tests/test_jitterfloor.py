# tepna-capture — test_jitterfloor.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""jitterfloor: planted-value recovery, the drawn-axis refusal, and every parse rejection path."""

import json
import os
import statistics
import time

import pytest


import jitterfloor as jf


def _row(ts, device, meas, first_ns):
    return "%s;%s;%s;%d;%d;73" % (ts, device, meas, first_ns, first_ns + 500_000_000)


def _stamp(sec):
    return "2026-08-21T21:%02d:%02d.%03d" % (int(sec // 60), int(sec % 60), int((sec * 1000) % 1000))


def _write_night(tmp_path, name, lines):
    p = tmp_path / ("%s_PMDARRIVAL.csv" % name)
    p.write_text("Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples\n" + "\n".join(lines) + "\n")
    return p


def test_the_DEVICE_CLOCK_resolves_the_DST_FOLD_and_not_the_previous_host_stamp(tmp_path, monkeypatch):
    """`resolve_ms(dt, dev_ms=first_ns / 1e6)` — the `dev_ms` argument, which nothing here observed.

    On 2026-11-01 the box's wall clock passes 01:00–02:00 TWICE, so a stamp inside the fold has two
    possible instants an hour apart. `LocalStampResolver` resolves it from the DEVICE clock when it has
    an offset to compare against, and falls back to "later than the previous host stamp" when it does
    not. Those two rules DISAGREE on the second pass: the fallback picks the FIRST (EDT) candidate
    because it is still ≥ the previous stamp, while the device — whose counter is monotonic and has
    advanced a real hour — picks the SECOND (EST) one, which is the true instant.

    So this file holds a pre-fold row to establish the offset, then a fold row whose device counter has
    advanced ~1 h. Dropping `dev_ms` or passing None sends the fold row an hour into the past, and the
    floor is computed over host↔device differences, so the whole stream's estimate moves with it."""
    before = os.environ.get("TZ")
    monkeypatch.setenv("TZ", "America/New_York")
    time.tzset()
    try:
        q = tmp_path / "fold_PMDARRIVAL.csv"
        rows = ["Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples"]
        # Pre-fold, unambiguous: 00:30 EDT. Device at 0 s, so prev_offset is established here.
        rows.append("2026-11-01T00:30:00.000;H10;ECG;0;7812500;130")
        # INSIDE the fold, on the SECOND pass: wall clock 01:30, device counter at 7200 s.
        #
        # ⚠️ 7200 and not 3600, and the difference is the whole test. The second pass through 01:30 is
        # TWO hours after 00:30 EDT, because the hour 01:00–02:00 has already been spent once. I first
        # wrote 3600 s, which describes the FIRST pass — and there both rules agree on the earlier
        # candidate, so the test passed with `dev_ms=None` planted and asserted nothing at all. A
        # two-hour advance is what makes the device clock and the previous-host fallback DISAGREE.
        rows.append("2026-11-01T01:30:00.000;H10;ECG;7200000000000;7200007812500;130")
        rows.append("2026-11-01T01:30:01.000;H10;ECG;7201000000000;7201007812500;130")
        q.write_text("\n".join(rows) + "\n")

        streams = jf.parse_pmdarrival(q)
        assert "H10|ECG" in streams, streams
        hosts = [h for h, _ in streams["H10|ECG"]]
        assert len(hosts) == 3, hosts
        # The fold rows must land an hour AFTER the naive EDT reading of 01:30 — i.e. the host↔device
        # difference stays flat across the seam instead of jumping by 3,600,000 ms.
        diffs = [h - (ns / 1e6) for h, ns in streams["H10|ECG"]]
        assert abs(diffs[1] - diffs[0]) < 1000.0, (
            diffs,
            "the device clock must have resolved the fold: a 3.6e6 ms jump here means the fold row was "
            "placed on the FIRST pass, which is what dropping dev_ms does",
        )
        assert abs(diffs[2] - diffs[0]) < 1000.0, diffs
    finally:
        if before is None:
            monkeypatch.delenv("TZ", raising=False)
        else:
            monkeypatch.setenv("TZ", before)
        time.tzset()


def test_an_UNDECODABLE_BYTE_in_the_file_is_REPLACED_not_raised(tmp_path):
    """`read_text(encoding="utf-8", errors="replace")`, both keywords. A sidecar with one bad byte — a
    torn write, a bad sector — must still yield a floor from the rows that ARE readable. Strict
    decoding raises instead, which turns one corrupt byte into a lost night of jitter data.

    The bad byte is placed in a row the parser will reject anyway, so the measurement is unchanged and
    the test is about the READ surviving, not about the value."""
    good = (
        "Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples\n"
        "2026-06-10T22:00:00.000;H10;ECG;1000000000;1007812500;130\n"
        "2026-06-10T22:00:01.000;H10;ECG;2000000000;2007812500;130\n"
        "2026-06-10T22:00:02.000;H10;ECG;3000000000;3007812500;130\n"
    )
    clean = tmp_path / "clean_PMDARRIVAL.csv"
    clean.write_text(good)
    dirty = tmp_path / "dirty_PMDARRIVAL.csv"
    with open(dirty, "wb") as fh:
        fh.write(good.encode())
        fh.write(b"2026-06-10T22:00:03.000;H1\xff0;ECG;notanumber;x;130\n")

    want = jf.parse_pmdarrival(clean)
    got = jf.parse_pmdarrival(dirty)  # must not raise
    assert got == want, (got, want, "the readable rows must give the same answer")


def test_a_SEVEN_column_file_is_read_not_silently_skipped(tmp_path):
    """🔴 THE BREAK E11 WOULD HAVE SHIPPED, and the reason the other 30 tests here could not see it.

    E11 appended `first_sample_idx` to `_PMDARRIVAL.csv` for the O2Ring, which has no clock. This
    reader gated on `len(parts) != 6`, so against a seven-column file it skipped EVERY ROW — and
    skipping is invisible here by design: the floor is a MINIMUM over parsed rows, so "no rows" yields
    nothing rather than reding anything. Every existing test fed a six-column fixture, so the whole
    file passed while the first night after the box restarts would have read as empty.

    The two shapes are asserted to give the SAME floor, which is the real contract: an appended column
    is not information this function uses, and it must not change the answer."""
    six = _real_clock_stream(n=60)
    seven = [ln + ";4000" for ln in six]
    p6 = _write_night(tmp_path, "six_20261004220000", six)
    p7 = tmp_path / "seven_20261004220000_PMDARRIVAL.csv"
    p7.write_text(
        "Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples;first_sample_idx\n"
        + "\n".join(seven)
        + "\n"
    )
    got6 = jf.parse_pmdarrival(p6)
    got7 = jf.parse_pmdarrival(p7)
    assert got7, "a seven-column file must not read as EMPTY — that is the silent skip"
    assert {k: len(v) for k, v in got7.items()} == {k: len(v) for k, v in got6.items()}, (got6, got7)
    assert got7 == got6, "an appended column this function does not read must not change its answer"

    # AND A ROW WITH NO DEVICE CLOCK IS STILL SKIPPED, for its own reason: the ring's frame rows carry
    # a blank `first_sensor_ns`, and a floor cannot be taken against a device time that does not exist.
    # That skip is CORRECT and must survive the widening — it is `int(parts[3])` failing, not the width.
    ring = [ln.split(";")[0] + ";O2Ring-S;PPG_FRAME;;;20;4000" for ln in six[:5]]
    p8 = tmp_path / "ring_20261004220000_PMDARRIVAL.csv"
    p8.write_text(
        "Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples;first_sample_idx\n"
        + "\n".join(ring)
        + "\n"
    )
    assert jf.parse_pmdarrival(p8) == {}, "a clockless row has no floor to contribute"


def _real_clock_stream(n=120, base_s=0.5, jitter_ms=(3, -3)):
    """Device clock with CRYSTAL-SCALE wander; host arrivals carry alternating planted jitter.

    The wander term matters: a perfectly exact synthetic clock has constant deltas and is
    INDISTINGUISHABLE from a drawn axis — the detector (matching clock.js semantics) correctly
    refuses it. Real crystals never produce concentration >= 99 %, so neither does this fixture.
    """
    lines = []
    wobble = (0.31, -0.17, 0.23, -0.29, 0.11, -0.37, 0.19, -0.13)  # ms, sub-jitter scale
    for i in range(n):
        host_s = i * base_s + jitter_ms[i % len(jitter_ms)] / 1000.0
        dev_ns = int(i * base_s * 1e9 + wobble[i % len(wobble)] * 1e6)
        lines.append(_row(_stamp(host_s), "Polar H10 X", "ecg", dev_ns))
    return lines


def test_planted_jitter_recovered_vs_device(tmp_path):
    _write_night(tmp_path, "h10", _real_clock_stream())
    out = jf.night_floor(tmp_path)
    f = out["floor"]
    assert f is not None and f["method"] == "vs-device" and not f["device_axis_drawn"]
    # host deltas alternate base±6ms around an exact device schedule → MAD of residual = 6
    assert 5.0 <= f["jitter_ms"] <= 7.0, f
    assert abs(f["base_ms"] - 500.0) < 1.0, f
    assert f["stream"] == "Polar H10 X|ecg"


def test_drawn_axis_refused_and_folded_fallback(tmp_path):
    # device deltas ALL identical (index × rate — the O2Ring shape) while host jitter is real:
    # vs-device would launder host jitter into agreement, so the drawn axis must be detected
    lines = []
    for i in range(120):
        host_s = i * 0.5 + (0.004 if i % 2 else -0.004)
        lines.append(_row(_stamp(host_s), "O2Ring R", "spo2", int(i * 0.5e9)))
    # drawn: device deltas constant → concentration 1.0... but so is a PERFECT real clock; the
    # discriminator is concentration, and a perfect synthetic clock is indistinguishable from a
    # drawn one BY DESIGN (clock.js draws the same conclusion). The refusal is the honest path.
    _write_night(tmp_path, "ring", lines)
    out = jf.night_floor(tmp_path)
    f = out["floor"]
    assert f is not None and f["method"] == "folded" and f["device_axis_drawn"]
    assert 7.0 <= f["jitter_ms"] <= 9.0, f  # ±4 ms POSITION jitter is ±8 ms DELTA jitter
    assert abs(f["base_ms"] - 500.0) < 10.0, f


def test_missed_frames_do_not_inflate_folded_jitter(tmp_path):
    # every 3rd frame missing: gaps of 2×base must fold out, not read as 500 ms of "jitter".
    #
    # 🔴 THIS FIXTURE IS THE ONE THAT CAUGHT `_folded_base`, and it could not reach it before the
    # lattice guard landed: its axis is `int(i * 0.5e9)`, exactly drawn, so the corrected guard routes
    # it to `folded` where the old modal guard sent it to `vs-device`. Measured 2026-09-13, the old
    # relative score then picked base 999 ms and reported jitter 248 ms; the fit-count score picks
    # 499.5 ms and reports 2 ms. Both numbers come from this fixture — keep it.
    #
    # The deltas are bimodal ON PURPOSE (half ~500 ms, half ~1000 ms, one more big than small): that is
    # what makes a MEDIAN residual land inside one cluster and describe half the data, which was the
    # defect underneath the ranking bug. A fixture with a single delta population cannot express it.
    # The miss rate is deliberately high enough that Q3 lands INSIDE the doubled-gap cluster if
    # the fold formula is broken — half-IQR is translation-invariant, so a fold that merely
    # SHIFTS residuals is invisible unless the k=2 gaps land in the quartile span.
    lines = []
    for i in range(220):
        if i % 3 == 2:
            continue
        host_s = i * 0.5 + (0.002 if i % 2 else -0.002)
        lines.append(_row(_stamp(host_s), "O2Ring R", "spo2", int(i * 0.5e9)))
    _write_night(tmp_path, "ring", lines)
    f = jf.night_floor(tmp_path)["floor"]
    assert f is not None and f["jitter_ms"] < 10.0, f


def test_short_stream_yields_no_floor(tmp_path):
    _write_night(tmp_path, "h10", _real_clock_stream(n=20))
    out = jf.night_floor(tmp_path)
    assert out["floor"] is None and out["streams"] == {}


def test_best_sampled_session_wins_per_stream(tmp_path):
    _write_night(tmp_path, "a", _real_clock_stream(n=110))
    _write_night(tmp_path, "b", _real_clock_stream(n=140))
    out = jf.night_floor(tmp_path)
    assert out["streams"]["Polar H10 X|ecg"]["n_frames"] == 140  # the better-sampled session file wins


def test_malformed_rows_are_dropped_not_guessed(tmp_path):
    # malformed rows FIRST: a parser that stops at the first bad row (break, not continue)
    # would drop every good row after it, which appended-at-the-end bad rows cannot detect
    lines = [
        "not;enough;fields",
        "2026-08-21 21:00:00.000;Polar H10 X;ecg;1;2;3",  # space, not T — wrong format
        "2026-08-21T21:00:00.000;Polar H10 X;ecg;NOTANUMBER;2;3",
    ]
    lines += _real_clock_stream(n=110)
    streams = jf.parse_pmdarrival(_write_night(tmp_path, "h10", lines))
    assert len(streams["Polar H10 X|ecg"]) == 110


def test_stamp_parser_rejects_and_accepts():
    assert jf._parse_stamp("2026-08-21T21:47:00.915") is not None
    assert jf._parse_stamp("21:47:00.915") is None
    assert jf._parse_stamp("2026-08-21T21:47:00") is None  # no millis — not the writer's format


def test_folded_base_prefers_relative_score():
    # 200 ms base with ±20 ms jitter: an absolute argmin folds "better" into ~50 ms (measured on
    # the btmon sibling, 2026-08-23); the relative score must keep the true base
    deltas = [200 + (20 if i % 2 else -20) for i in range(40)]
    assert abs(jf._folded_base([float(d) for d in deltas]) - 200.0) < 25.0


def test_cli_paths(tmp_path, capsys):
    assert jf.main([]) == 0
    assert "usage" in capsys.readouterr().out
    assert jf.main(["--help"]) == 0
    capsys.readouterr()
    _write_night(tmp_path, "h10", _real_clock_stream())
    assert jf.main([str(tmp_path)]) == 0
    out = capsys.readouterr().out
    assert "DELIVERY-JITTER FLOOR" in out and "vs-device" in out
    assert jf.main([str(tmp_path), "--json"]) == 0
    parsed = json.loads(capsys.readouterr().out)
    assert parsed["floor"]["stream"] == "Polar H10 X|ecg"
    empty = tmp_path / "empty"
    empty.mkdir()
    assert jf.main([str(empty)]) == 1
    assert "no floor claimable" in capsys.readouterr().out


def test_folded_base_small_interval_break():
    # median/m dips under the 8 ms guard → the candidate loop BREAKS rather than folding into it
    deltas = [20.0 + (0.5 if i % 2 else -0.5) for i in range(40)]
    # `None` is now a legal answer (no positive gap), so the floor assertion names both halves.
    base = jf._folded_base(deltas)
    assert base is not None and base >= 8.0


def test_worse_sampled_session_does_not_replace(tmp_path):
    # the smaller session arrives SECOND — the prev-wins branch (n_frames not greater)
    _write_night(tmp_path, "a", _real_clock_stream(n=140))
    _write_night(tmp_path, "b", _real_clock_stream(n=110))
    out = jf.night_floor(tmp_path)
    assert out["streams"]["Polar H10 X|ecg"]["n_frames"] == 140


def test_floor_is_min_across_streams(tmp_path):
    # two streams, second jitterier — the floor keeps the first (floor-not-replaced branch)
    lines = _real_clock_stream(n=120, jitter_ms=(2, -2))
    noisy = []
    wobble = (0.31, -0.17, 0.23, -0.29)
    for i in range(120):
        host_s = i * 0.5 + (0.02 if i % 2 else -0.02)
        dev_ns = int(i * 0.5e9 + wobble[i % len(wobble)] * 1e6)
        noisy.append(_row(_stamp(host_s), "Verity V", "ppg", dev_ns))
    _write_night(tmp_path, "mix", lines + noisy)
    out = jf.night_floor(tmp_path)
    assert len(out["streams"]) == 2
    assert out["floor"]["stream"] == "Polar H10 X|ecg"


def test_jitter_scale_is_quartile_based():
    # pins the exact quantile grid (n=4): quantiles([0..19], n=4) = [4.25, 9.5, 14.75]
    assert jf._jitter_scale([float(x) for x in range(20)]) == 5.25


_G = 500_000_000  # 500 ms in ns — the grid every fixture below is built on


def test_drawn_lattice_boundary_is_inclusive():
    # 99 of 100 deltas on the lattice → share == DRAWN_CONCENTRATION → drawn (>=, not >)
    assert jf._device_axis_is_drawn([_G] * 99 + [_G + 1]) is True
    # 98/100 is below the bound
    assert jf._device_axis_is_drawn([_G] * 98 + [_G + 1, _G + 3]) is False


def test_a_real_crystal_is_not_convicted_by_one_ns_of_wander():
    # A real clock misses the lattice by NANOSECONDS and must survive: `%` is exact, so a single ns
    # of wander is enough to be off-grid. This is the mirror of the plant below — a guard that
    # cannot clear an honest axis is as useless as one that cannot catch a drawn one.
    assert jf._device_axis_is_drawn([_G + (1 if i % 2 else -1) for i in range(100)]) is False


def test_an_axis_that_never_advances_is_drawn():
    # ∅ Verity `ppi`: 100 % zero device deltas in both arms on the real corpus. Not a clock, so
    # vs-device must not run against it. The old modal test reached this verdict by coincidence.
    assert jf._device_axis_is_drawn([0] * 100) is True


def test_DROPPED_FRAMES_DO_NOT_HIDE_A_DRAWN_AXIS():
    """🔴 THE REGRESSION PLANT — this is the exact shape that shipped past the modal guard.

    The O2Ring's axis is drawn (`sample_index × 1 s`), but dropped frames put ~2 % of the mass on
    2×/3×/4× the grid, dropping the MODAL share to 0.9787 on the real corpus — under the 0.99 bar.
    So the old detector passed it and vs-device ran against a fabricated clock.

    The plant is built to pass the OLD test and fail the NEW one, and both halves are asserted here
    so it can never quietly become vacuous."""
    deltas = [_G] * 97 + [2 * _G] * 2 + [3 * _G]  # modal share 0.97, lattice share 1.00
    modal_share = deltas.count(_G) / len(deltas)
    assert modal_share < jf.DRAWN_CONCENTRATION, "the plant must DEFEAT the retired modal test"
    assert jf._device_axis_is_drawn(deltas) is True, "the lattice test must CATCH it"


def test_being_an_integer_multiple_is_not_enough_to_convict():
    """⚠️ THE OTHER HALF, and the reason the obvious fix is wrong. A REAL clock at a fixed frame
    interval also emits 2×/3× of its modal when frames are missed — measured on the corpus, Polar
    H10 `acc` scores 0.9930 and `ecg` 0.9990 on a multiple-of-the-MODAL test. Only EXACTNESS
    separates them, so a real axis whose deltas are near-multiples must still read as real."""
    real = []
    for i in range(100):
        step = _G if i % 7 else 2 * _G  # genuine dropped frames
        real.append(step + (37 if i % 2 else -53))  # ...and genuine sub-µs crystal wander
    assert jf._device_axis_is_drawn(real) is False


def test_folded_base_finds_half_median_grid():
    # deltas alternating 300/900 (grid 300; median lands at 600): only m=2 recovers the true
    # base — dropping the m=2 candidate, or inverting med/m to med*m, returns 600
    deltas = [300.0 + 0.5 * (1 if i % 2 else -1) if i % 4 < 2 else 900.0 for i in range(40)]
    assert abs(jf._folded_base(deltas) - 300.0) < 5.0


def test_folded_base_floor_boundary():
    # a genuine 8.0 ms grid with doubled gaps: c=8.0 must still be SCORED (< 8, not <= 8) and
    # returned; the floor constant is exactly 8.0
    deltas = [8.0 if i % 2 else 24.0 for i in range(40)]
    assert jf._folded_base(deltas) == 8.0
    # grid 8.5: scored (a < 9 guard would break out before scoring it) and returned
    deltas = [8.5 if i % 2 else 25.5 for i in range(40)]
    assert abs(jf._folded_base(deltas) - 8.5) < 0.1


def test_min_frames_boundary(tmp_path):
    # exactly MIN_FRAMES rows is ENOUGH (the guard is <, not <=)
    _write_night(tmp_path, "h10", _real_clock_stream(n=jf.MIN_FRAMES))
    assert jf.night_floor(tmp_path)["floor"] is not None


def test_ns_to_ms_conversion_is_exact(tmp_path):
    # 1000-second frames make a 1-ppm error in the ns→ms constant visible in base_ms
    lines = []
    for i in range(110):
        host_s = i * 1000.0 + (0.003 if i % 2 else -0.003)
        wobble = (0.31, -0.17, 0.23, -0.29)[i % 4]
        lines.append(_row(_stamp_abs(i * 1000.0), "Polar H10 X", "ecg", int(i * 1e12 + wobble * 1e6)))
        del host_s
    _write_night(tmp_path, "h10", lines)
    f = jf.night_floor(tmp_path)["floor"]
    assert f is not None and abs(f["base_ms"] - 1000000.0) < 0.5  # a 1-ppm constant error shifts this by ~1.0


def _stamp_abs(sec):
    h = int(sec // 3600) % 24
    m = int((sec % 3600) // 60)
    s = sec % 60
    return "2026-08-21T%02d:%02d:%06.3f" % (h, m, s)


def test_cli_json_shape_is_pinned(tmp_path, capsys):
    _write_night(tmp_path, "h10", _real_clock_stream())
    assert jf.main([str(tmp_path), "--json"]) == 0
    out = capsys.readouterr().out
    lines = out.splitlines()
    # indent=1 exactly: nested keys start with a single space
    assert any(ln.startswith(' "') and not ln.startswith('  "') for ln in lines)
    # sort_keys: "floor" precedes "streams"
    assert out.index('"floor"') < out.index('"streams"')


def test_cli_help_prints_module_doc(capsys):
    jf.main(["--help"])
    assert "PMDARRIVAL" in capsys.readouterr().out


def test_cli_table_lists_every_stream(tmp_path, capsys):
    _write_night(tmp_path, "h10", _real_clock_stream())
    jf.main([str(tmp_path)])
    out = capsys.readouterr().out
    # the stream appears in its own table row AND in the floor line — a dropped table row
    # (or a broken row format) leaves only one occurrence
    assert out.count("Polar H10 X|ecg") == 2


def test_drawn_axis_missed_frames_fold_out():
    # the O2Ring reality: a drawn device axis stays CONTINUOUS (pure counter) while BLE drops
    # host frames — so host deltas mix 1× and 2× the base while device deltas stay constant.
    # The fold must remove the 2× gaps; a broken fold (sign flip, or dividing instead of
    # multiplying back) leaves a bimodal residual whose half-IQR is ~base/2, not the jitter.
    rows = []
    j = 0
    for i in range(240):
        if i % 3 == 2:
            continue  # host never saw this frame
        host_ms = i * 500.0 + (2.0 if i % 2 else -2.0)
        rows.append((host_ms, int(j * 0.5e9)))  # device counter advances per DELIVERED frame
        j += 1
    r = jf.stream_jitter(rows)
    assert r is not None and r["method"] == "folded" and r["device_axis_drawn"]
    assert r["jitter_ms"] < 10.0, r


def test_folded_base_m3_and_m4_grids():
    # 400/800 mix (median 600): the m=3 candidate (200) folds both clusters to zero, and so does the
    # 400 the LOWER-QUARTILE gap anchors. This assertion read 200 until 2026-12-04, and 200 is a divisor of
    # 400 — which the `_folded_base` docstring says must never win, "or the fold reports a base that
    # is a submultiple of the real schedule". The old answer obeyed that rule only by accident: 400 was
    # absent from a ladder anchored on the median alone, so the rule had nothing to reject. The answer
    # moves to 400 deliberately, and the tie rule now decides it rather than the ladder's reach.
    d38 = [400.0 + (0.5 if i % 2 else -0.5) if i % 4 < 2 else 800.0 for i in range(40)]
    assert abs(jf._folded_base(d38) - 400.0) < 1.0, jf._folded_base(d38)
    # 100/700 mix (median 400): only the m=4 candidate (100) folds both clusters to zero
    d47 = [100.0 if i % 2 else 700.0 for i in range(40)]
    assert jf._folded_base(d47) == 100.0


def test_folded_base_hysteresis_keeps_incumbent():
    # 30×100 + 10×150 (median 100): c=50 also scores exactly 0, TYING the incumbent — a tie
    # must keep the FIRST (largest) base (strict <, not <=), else the cascade walks to 25
    tie = [100.0] * 30 + [150.0] * 10
    assert jf._folded_base(tie) == 100.0
    # 20×100 + 20×150 (median 125): the smaller candidates score worse but within ~2× — a
    # loosened switch threshold (anything above 0.95) walks down to 31.25
    near = [100.0] * 20 + [150.0] * 20
    assert jf._folded_base(near) == 125.0


def test_folded_base_prefers_the_true_base_over_its_own_divisors(tmp_path):
    # THE MIRROR CONTROL for the fit-count score. Every divisor of the true base fits the lattice
    # perfectly, so a fit-count alone TIES them; only "ties go to the largest candidate" separates
    # them. Without that rule this returns 250 (or 166.7) and every genuine 500 ms delta still folds
    # to ~0 residual — a base that is wrong while the jitter it produces looks right, which is why
    # this asserts the BASE and not only the jitter.
    lines = []
    for i in range(300):
        host_s = i * 0.5 + (0.002 if i % 2 else -0.002)
        lines.append(_row(_stamp(host_s), "O2Ring R", "spo2", int(i * 0.5e9)))
    _write_night(tmp_path, "ring", lines)
    f = jf.night_floor(tmp_path)["floor"]
    assert f is not None and 495.0 <= f["base_ms"] <= 505.0, f


def test_folded_base_is_not_fooled_by_a_median_residual_that_describes_half_the_data(tmp_path):
    # THE PLANT the ranking fix owes: deltas bimodal at base and 2x base, arranged so the MEDIAN
    # absolute residual against the 2x candidate lands in the small cluster and reads ~1 ms — the
    # artefact that made the retired score rank 2x best. Asserted on the BASE, because the retired
    # code produced a plausible-looking small residual while choosing the wrong lattice.
    lines = []
    for i in range(220):
        if i % 3 == 2:
            continue
        host_s = i * 0.5 + (0.002 if i % 2 else -0.002)
        lines.append(_row(_stamp(host_s), "O2Ring R", "spo2", int(i * 0.5e9)))
    _write_night(tmp_path, "ring", lines)
    f = jf.night_floor(tmp_path)["floor"]
    assert f is not None, f
    assert 495.0 <= f["base_ms"] <= 505.0, f  # retired score returned 999.0 here
    assert f["jitter_ms"] < 10.0, f  # ... and 248.0 ms of "jitter" with it


def test_an_ABSENT_arrival_sidecar_RAISES_rather_than_reading_as_an_EMPTY_night(tmp_path):
    """The reader takes a path its caller found, so it never catches the error — and that is the
    contract this test pins.

    `{}` already means something here: the file was read and no row contributed a floor, which the
    clockless-ring case above asserts. Were an absent file to answer `{}` too, the two states would
    arrive at the caller as one. The floor is a MINIMUM over parsed rows, so no rows reds nothing: a
    night whose sidecar the box never wrote would report a floor taken over nothing at all.

    Row `2026-11-04-six-box-sidecar-readers-cite-no-absent-path-test`.
    """
    absent = tmp_path / "gone_20261004220000_PMDARRIVAL.csv"
    assert not absent.exists()
    with pytest.raises(OSError):
        jf.parse_pmdarrival(absent)

    # UNREADABLE, by the same rule and without monkeypatching open(): a directory in the file's place.
    unreadable = tmp_path / "dir_20261004220000_PMDARRIVAL.csv"
    unreadable.mkdir()
    with pytest.raises(OSError):
        jf.parse_pmdarrival(unreadable)

    # The CONTROL, so the raise above is not simply what this function always does: a header-only file
    # IS read, and answers the empty dict that means "no row contributed".
    empty = tmp_path / "header_20261004220000_PMDARRIVAL.csv"
    empty.write_text("Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples\n")
    assert jf.parse_pmdarrival(empty) == {}


# ── A ZERO HOST GAP ──────────────────────────────────────────────────────────────────────────────
# The host stamp carries milliseconds, so two frames can share one and their gap is 0.0 ms. A bare
# `min(host_deltas)` handed `_lattice_fit` a zero divisor, and `night_floor` RAISED on 16 of the 98
# archive nights in the 2026-08-25 → 2026-11-30 window (board #11454; re-measured 2026-12-02).
def test_a_zero_host_gap_scores_instead_of_raising():
    deltas = [0.0] + [100.0 + (0.4 if i % 2 else -0.4) for i in range(60)]
    base = jf._folded_base(deltas)
    assert base is not None and abs(base - 100.0) < 1.0, base


def test_the_smallest_POSITIVE_gap_still_BOUNDS_the_candidates():
    """The raise hid a second consequence, so catching it is not the fix.

    `multiples_only` says nothing at zero, and `c < smallest * 0.9` reads `c < 0` and never breaks. A
    guard that only caught the ZeroDivisionError would therefore let the fold subdivide genuine
    irregularity. These gaps are 30×100 and 10×150: no missed frame explains a 150, so 50 ms is no
    one's schedule — and 50 fits every gap exactly, which is precisely why it wins once the bound is
    gone. The answer must stay 100."""
    deltas = [0.0] + [100.0] * 30 + [150.0] * 10
    base = jf._folded_base(deltas)
    assert base is not None and abs(base - 100.0) < 1.0, f"subdivided to {base}"


def test_every_gap_zero_claims_NO_floor_rather_than_a_0_ms_one():
    """§∅ — every frame shares one host millisecond, so the host clock shows no gap and names no
    schedule. The answer is absence, never a 0 ms floor, and never 8 ms from the candidate guard."""
    assert jf._folded_base([0.0] * 60) is None
    rows = [(1000.0, i * 500_000_000) for i in range(120)]
    assert jf.stream_jitter(rows) is None


def test_a_night_of_zero_gaps_only_reports_no_claimable_floor(tmp_path, capsys):
    lines = [_row(_stamp(12.0), "O2Ring R", "spo2", int(i * 0.5e9)) for i in range(120)]
    _write_night(tmp_path, "zero", lines)
    out = jf.night_floor(tmp_path)
    assert out["streams"] == {} and out["floor"] is None
    assert jf.main([str(tmp_path)]) == 1
    said = capsys.readouterr().out
    assert "under 99 measured (positive) host gaps" in said and "no floor claimable" in said


def test_one_zero_gap_does_not_stop_a_night_from_scoring(tmp_path):
    """The 16 archive nights read like this: one shared millisecond inside an otherwise ordinary
    drawn-axis stream. The night must score, and its base must stay the real one."""
    lines = []
    for i in range(140):
        host_s = 12.0 + i * 0.5 + (0.004 if i % 2 else -0.004)
        if i == 77:
            host_s = 12.0 + 76 * 0.5 + 0.004  # the same millisecond as frame 76
        lines.append(_row(_stamp(host_s), "O2Ring R", "spo2", int(i * 0.5e9)))
    _write_night(tmp_path, "onezero", lines)
    f = jf.night_floor(tmp_path)["floor"]
    assert f is not None and f["method"] == "folded", f
    assert abs(f["base_ms"] - 500.0) < 10.0, f


# ── A ZERO HOST GAP IS AN UNMEASURED INTERVAL, NEVER A 0 ms SCHEDULE ─────────────────────────────
# Measured 2026-12-03, read-only, over the same 98 archive nights as the raise above: 32 drawn-axis
# streams carry a non-positive host gap, `jitter_ms` moves on 14 of them once those gaps leave the
# estimate, and the base on 12. Every one of them is a shared millisecond — the window holds no
# negative gap at all, so a backwards host clock is not part of this.
# The coalesced share is 20 of 120 frames, which is the 17.44 % maximum the census measured on one
# archive stream. The jitter is a deterministic sweep of ±10 ms, not two values: a half-IQR over a
# two-point population cannot move until the zeros pass a quartile, and real delivery jitter is a
# spread. The generator states both choices because they decide what the direction test can see.
def _coalesced_rows(n=120, period=500.0, coalesce_every=6):
    """A drawn-axis stream on a `period` ms schedule, where every `coalesce_every`-th frame carries
    the host millisecond of the frame before it. That is what a coalesced delivery looks like: the
    first frame arrived late and the second arrived with it."""
    host, rows = 0.0, []
    for i in range(n):
        coalesced = coalesce_every > 0 and i > 0 and i % coalesce_every == 0
        host += 0.0 if coalesced else period + (((i * 37) % 21) - 10.0)
        rows.append((host, i * int(period * 1e6)))
    return rows


def test_a_ZERO_GAP_NEVER_SEEDS_THE_CANDIDATE_BASE():
    """The median SEEDS every candidate, so on a bimodal stream a few zeros move the whole estimate.

    One archive stream of 850 gaps holds 13 of them, and its median crosses the cliff between its
    two clusters: 90 ms with the zeros and 4168 ms without. This fixture is that shape in little."""
    measured = [2.0] * 40 + [5000.0] * 41
    with_zeros = [0.0] * 13 + measured
    # ANTI-VACUITY — the fixture really straddles the cliff, and the old seed fell to the 8 ms guard.
    assert statistics.median(with_zeros) == 2.0
    assert statistics.median(measured) == 5000.0
    assert max(statistics.median(with_zeros), 8.0) == 8.0
    # The seed, the bound and the fit all read the measured gaps, so the zeros move nothing.
    assert jf._folded_base(measured) == 5000.0
    assert jf._folded_base(with_zeros) == jf._folded_base(measured)


def test_a_ZERO_GAP_IS_NO_PERFECTLY_SCHEDULED_DELIVERY():
    """A folded residual is `d - round(d / base) * base`, which is exactly 0 for a zero gap. Each
    coalesced pair therefore read as one flawless delivery and lowered the half-IQR."""
    rows = sorted(_coalesced_rows())
    r = jf.stream_jitter(rows)
    assert r is not None and r["method"] == "folded", r
    hd = [b[0] - a[0] for a, b in zip(rows, rows[1:])]
    base = jf._folded_base([d for d in hd if d > 0])
    assert base is not None
    old = jf._jitter_scale([d - round(d / base) * base for d in hd])
    new = jf._jitter_scale([d - round(d / base) * base for d in hd if d > 0])
    # THE DEFECT DIRECTION — the zeros flattered the number, and the record now carries the other.
    assert old < new, (old, new)
    assert abs(r["jitter_ms"] - round(new, 3)) < 0.01, (r["jitter_ms"], new)
    n_zero = sum(1 for d in hd if d == 0)
    assert n_zero == 19, n_zero  # ANTI-VACUITY: the plant really coalesced that many frames
    assert r["n_coalesced"] == n_zero and r["coalesced_share"] == round(n_zero / len(hd), 4), r


def test_a_STREAM_WITH_NO_COALESCED_FRAME_SAYS_SO_AND_KEEPS_ITS_JITTER():
    """CONTROL — the same generator with nothing coalesced. The count is 0, never absent, and the
    jitter still describes the ±3 ms schedule."""
    rows = sorted(_coalesced_rows(coalesce_every=0))
    r = jf.stream_jitter(rows)
    assert r is not None and r["method"] == "folded", r
    assert r["n_coalesced"] == 0 and r["coalesced_share"] == 0.0, r
    assert r["jitter_ms"] > 0.0, r


# ── THE SAME ZERO GAP ON THE vs-device PATH ──────────────────────────────────────────────────────
# Measured 2026-12-03, read-only, over the same 98 archive nights: 85 of 575 real-clock streams carry
# a non-positive host gap, and `jitter_ms` moves on 60 of them once those gaps leave the residual.
# The move runs in BOTH directions — 15.093 -> 17.406 ms on one headband stream and 13.320 -> 11.454 ms
# on another — so this test asserts the measured-only value and a change, never a direction.
#
# THE FIXTURE EXAGGERATES THE SHARE ON PURPOSE, and the number below states it: 24.4 % of the pairs
# batch, against the 14.7 % maximum the census measured. A half-IQR cannot move until the dropped
# residuals cross a quartile, and at the real share the same generator moves the value by 0.004 ms,
# which no assertion can separate from the fix. The mechanism is the one the census measured.
def _batched_rows(n=160, period=15.0, amp=5, batch_every=4):
    """A REAL device clock plus batched host delivery. Two frames share one host millisecond, so the
    pair before the batch carries the whole wait and the batched pair carries 0. Host time stays
    conserved, which is what a batch does and a dropped stamp does not."""
    arrivals = [i * period + (((i * 37) % (2 * amp + 1)) - amp) for i in range(n)]
    for i in range(n):
        if batch_every > 0 and i > 0 and i % batch_every == 0:
            arrivals[i - 1] = arrivals[i]
    dev_ns, dev = 0, []
    for i in range(n):
        dev.append(dev_ns)
        dev_ns += int(period * 1e6) + ((i * 13) % 7) * 7919  # ns wobble: a real clock, no lattice
    return list(zip(arrivals, dev))


def test_a_ZERO_GAP_LEAVES_THE_VS_DEVICE_RESIDUAL_AND_ITS_PARTNER_STAYS():
    rows = sorted(_batched_rows())
    r = jf.stream_jitter(rows)
    assert r is not None and r["method"] == "vs-device", r
    hd = [b[0] - a[0] for a, b in zip(rows, rows[1:])]
    dd = [(b[1] - a[1]) / 1e6 for a, b in zip(rows, rows[1:])]
    n_zero = sum(1 for d in hd if d == 0)
    assert n_zero == 39, n_zero  # ANTI-VACUITY: the plant really batched that many pairs
    old = jf._jitter_scale([h - d for h, d in zip(hd, dd)])
    new = jf._jitter_scale([h - d for h, d in zip(hd, dd) if h > 0])
    assert abs(r["jitter_ms"] - round(new, 3)) < 0.01, (r["jitter_ms"], new)
    assert abs(old - new) > 1.0, (old, new)  # THE DEFECT — the zeros move the number
    assert r["n_coalesced"] == n_zero, r
    # The partner of each zero is a double-length gap. The host measured it, so it stays.
    assert max(hd) > 1.5 * statistics.median(dd), (max(hd), statistics.median(dd))
    # The base reads every device delta: the device clock measured each gap it was asked about.
    assert r["base_ms"] == round(statistics.median(dd), 2), r


def test_a_VS_DEVICE_STREAM_WITH_NO_MEASURED_HOST_GAP_CLAIMS_NO_FLOOR():
    """§∅ — a real device clock cannot rescue a host axis that separates no pair at all."""
    rows = [(1000.0, i * 500_000_000 + ((i * 13) % 7) * 7919) for i in range(120)]
    assert jf.stream_jitter(rows) is None


# ── THE THIRTEEN SURVIVORS OF THE ZERO-GAP DIFF (#6902, head 2d74c18d2) ───────────────────────────
# The diff-scoped mutation gate reported 13 survivors over the four lines that changed. Twelve die
# below. The thirteenth — the `-1.0` that seeds `best_fit` — carries a ledger entry instead, because
# `_lattice_fit` returns a share in [0, 1] and every candidate therefore beats any negative seed.


def test_the_SHORT_HELP_FLAG_PRINTS_THE_USAGE_LIKE_THE_LONG_ONE(capsys):
    """Both halves of one pair. `--help` was pinned above and `-h` was not, so a mutant may rename
    the short flag and keep the suite green."""
    for argv in ([], ["-h"], ["--help"]):
        assert jf.main(argv) == 0, argv
        assert "usage: jitterfloor.py" in capsys.readouterr().out, argv


def _barely_separated_rows(n=120, period=500.0, coalesce_every=6, barely_at=7):
    """`_coalesced_rows` with one pair the host SEPARATED BY ONE MILLISECOND. A 1 ms gap is a
    measured delivery: the host stamps say the two frames arrived one millisecond apart."""
    host, rows = 0.0, []
    for i in range(n):
        if i == 0:
            step = 0.0
        elif i == barely_at:
            step = 1.0
        elif coalesce_every > 0 and i % coalesce_every == 0:
            step = 0.0
        else:
            step = period + (((i * 37) % 21) - 10.0)
        host += step
        rows.append((host, i * int(period * 1e6)))
    return rows


def test_a_ONE_MILLISECOND_GAP_IS_MEASURED_AND_NEVER_COUNTED_AS_COALESCED():
    """The record counts the gaps the host could not separate. One millisecond separates a pair, so
    the count reads the zeros alone."""
    rows = sorted(_barely_separated_rows())
    hd = [b[0] - a[0] for a, b in zip(rows, rows[1:])]
    assert sum(1 for d in hd if d == 1.0) == 1, hd[:12]  # ANTI-VACUITY: the plant separated one pair
    n_zero = sum(1 for d in hd if d == 0.0)
    assert n_zero == 19, n_zero
    r = jf.stream_jitter(rows)
    assert r is not None and r["method"] == "folded", r
    assert r["n_coalesced"] == n_zero, r
    assert r["coalesced_share"] == round(n_zero / len(hd), 4), r


def _tracking_rows(n=140, amp=4.0):
    """A stream whose DEVICE CLOCK MEASURED the gaps the host saw: the frame interval swings 700 ->
    1100 ms, and each frame lands one delivery jitter after the interval the device reports."""
    host, dev_ns, out = 0.0, 0, []
    for i in range(n):
        gap = 700.0 + ((i * 97) % 41) * 10.0
        host += gap + (amp if i % 2 == 0 else -amp)
        dev_ns += int(gap * 1e6) + ((i * 13) % 7) * 7919  # ns wobble: a real clock, no lattice
        out.append((host, dev_ns))
    return out


def test_the_VS_DEVICE_RESIDUAL_SUBTRACTS_THE_DEVICE_GAP_FROM_THE_HOST_GAP():
    """Where the two clocks agree gap for gap, the residual is the delivery jitter alone: 4 ms
    planted, 4 ms read. A residual that ADDS the two clocks reads the frame interval instead."""
    rows = sorted(_tracking_rows())
    r = jf.stream_jitter(rows)
    assert r is not None and r["method"] == "vs-device", r
    hd = [b[0] - a[0] for a, b in zip(rows, rows[1:])]
    dd = [(b[1] - a[1]) / 1e6 for a, b in zip(rows, rows[1:])]
    assert max(dd) - min(dd) > 300.0, (min(dd), max(dd))  # ANTI-VACUITY: the device gaps do swing
    minus = jf._jitter_scale([h - d for h, d in zip(hd, dd)])
    plus = jf._jitter_scale([h + d for h, d in zip(hd, dd)])
    assert abs(minus - 4.0) < 0.1, minus
    assert plus > 50.0 * minus, (minus, plus)
    assert r["jitter_ms"] == round(minus, 3), (r["jitter_ms"], minus)


def _drifting_rows(n=101, gap=500.0, drift=0.2, barely_at=50):
    """A real-clock stream whose host axis gains `drift` ms per frame against the device, with one
    pair the host separated by a single millisecond. The residuals are a RAMP, so every member of
    the list moves the quartiles that publish the jitter."""
    host, dev_ns, out = 0.0, 0, []
    for i in range(n):
        host += 1.0 if i == barely_at else gap + i * drift
        dev_ns += int(gap * 1e6) + ((i * 13) % 7) * 7919
        out.append((host, dev_ns))
    return out


def test_the_BARELY_SEPARATED_PAIR_STAYS_IN_THE_RESIDUAL_AND_THE_JITTER_KEEPS_THREE_DECIMALS():
    """Two contracts over one stream. The 1 ms gap is measured, so it stays in the vs-device
    residual. And `jitter_ms` publishes three decimals, a microsecond floor on a millisecond
    number, so a fourth decimal publishes a digit the half-IQR of 100 frames cannot support."""
    rows = sorted(_drifting_rows())
    r = jf.stream_jitter(rows)
    assert r is not None and r["method"] == "vs-device", r
    hd = [b[0] - a[0] for a, b in zip(rows, rows[1:])]
    dd = [(b[1] - a[1]) / 1e6 for a, b in zip(rows, rows[1:])]
    assert sum(1 for d in hd if d == 1.0) == 1, hd[:12]
    keep = jf._jitter_scale([h - d for h, d in zip(hd, dd) if h > 0])
    drop = jf._jitter_scale([h - d for h, d in zip(hd, dd) if h > 1])
    assert abs(keep - drop) > 0.04, (keep, drop)  # ANTI-VACUITY: that one pair moves the number
    assert r["jitter_ms"] == round(keep, 3), (r["jitter_ms"], keep)
    assert round(keep, 4) != round(keep, 3), keep  # the fourth decimal is non-zero here


def test_a_ONE_MILLISECOND_GAP_DOES_SEED_THE_CANDIDATE_BASE():
    """The mirror of `test_a_ZERO_GAP_NEVER_SEEDS_THE_CANDIDATE_BASE`, over the same archive shape.
    A zero gap is an unmeasured interval and keeps no seat at the median. A one-millisecond gap is a
    measured delivery, so it drags the median that seeds every candidate across the cliff."""
    measured = [2.0] * 40 + [5000.0] * 41
    ones = [1.0] * 13 + measured
    zeros = [0.0] * 13 + measured
    assert jf._folded_base(measured) == 5000.0
    assert jf._folded_base(zeros) == jf._folded_base(measured)
    assert jf._folded_base(ones) == 8.0
    assert jf._folded_base(ones) != jf._folded_base(measured)


def test_a_LATTICE_SHARE_EXACTLY_AT_THE_DRAWN_BAR_LIFTS_THE_SMALLEST_GAP_BOUND():
    """The bar is inclusive. At exactly 0.99 the gaps ARE multiples of the smallest one, so the
    search may fold below 0.9 x smallest and reach the finer lattice that fits every gap."""
    deltas = [100.0] * 50 + [200.0] * 49 + [250.0]
    assert jf._lattice_fit(deltas, 100.0) == jf.DRAWN_CONCENTRATION  # ANTI-VACUITY: on the bar
    assert statistics.median(deltas) == 150.0
    assert jf._folded_base(deltas) == 50.0  # 50 ms fits 100, 200 and 250 alike; 150 ms fits none


def test_the_EIGHT_MILLISECOND_FLOOR_SEEDS_THE_BASE_WHEN_EVERY_CANDIDATE_FALLS_BELOW_IT():
    """A stream whose median gap sits under the floor claims the floor, never a 9 ms neighbour."""
    assert jf._folded_base([5.0, 5.0, 5.0]) == 8.0
    assert jf._folded_base([9.0, 9.0, 9.0]) == 9.0  # CONTROL: above the floor the median stands


def test_the_SMALLEST_GAP_BOUND_REJECTS_ONLY_CANDIDATES_UNDER_NINE_TENTHS_OF_IT():
    """Three mutants of one bound. A candidate AT 0.9 x smallest is kept, the multiplier is 0.9 and
    not its reciprocal, and it is 0.9 and not 1.9."""
    deltas = [100.0, 180.0, 180.0, 270.0]
    assert statistics.median(deltas) == 180.0
    assert jf._lattice_fit(deltas, 100.0) < jf.DRAWN_CONCENTRATION  # ANTI-VACUITY: the bound binds
    assert 100.0 * 0.9 == 90.0  # the candidate sits ON the bound, so `<` and `<=` part here
    assert jf._folded_base(deltas) == 90.0
    assert jf._lattice_fit(deltas, 90.0) > jf._lattice_fit(deltas, 180.0)


def test_ONE_DELTA_OF_MEMBERSHIP_CANNOT_SWING_THE_BASE():
    """A true twin: one carrier, one seed, and ONE delta of membership the only difference.

    The gaps are bimodal by construction — a 100 ms schedule with 40-frame drops. A median over that
    population lands in whichever cluster holds the most members, so one delta moves it from 100 to
    4000, and a ladder of `med/1 … med/4` then never offers a candidate near the real base. Measured
    2026-12-04 before the smallest gap anchored a ladder of its own: 4000.0 against 100.0, a 40x
    swing from one gap of 101."""
    short_wins = [100.0] * 51 + [4000.0] * 50
    long_wins = [100.0] * 50 + [4000.0] * 51
    assert jf._folded_base(short_wins) == 100.0, jf._folded_base(short_wins)
    assert jf._folded_base(long_wins) == 100.0, jf._folded_base(long_wins)
    # Non-vacuous: the two populations really do put the median in different clusters.
    assert statistics.median(short_wins) == 100.0
    assert statistics.median(long_wins) == 4000.0


def test_a_delta_ROUNDING_TO_ZERO_MULTIPLES_IS_NOT_ON_THE_CANDIDATES_LATTICE():
    """`FOLD_FIT_TOL * c` grows with the candidate, so a coarse candidate swallowed a short gap.

    Against c = 4000 a 100 ms gap rounds to zero multiples and sits 100 ms off the lattice, inside a
    1000 ms tolerance. That read as a fit, every candidate coarser than the short cluster scored 1.0,
    and the largest took the tie."""
    gaps = [100.0] * 50 + [4000.0] * 51
    assert jf._lattice_fit(gaps, 4000.0) == pytest.approx(51 / 101, abs=1e-9), jf._lattice_fit(gaps, 4000.0)
    # The real base still fits every gap: 100 is one interval and 4000 is forty of them.
    assert jf._lattice_fit(gaps, 100.0) == 1.0
    # k == 1 IS a fit — a gap of exactly one interval is the schedule itself, not a zero.
    assert jf._lattice_fit([100.0] * 10, 100.0) == 1.0


def test_the_MEDIAN_ANCHOR_still_carries_a_stream_with_ONE_anomalously_short_gap():
    """The median anchor is load-bearing, so adding the smallest gap must not replace it.

    One 50 ms gap among forty 1000 ms deliveries is no schedule. With the smallest gap as the only
    anchor the ladder tops out at 50 and the fold reports it, because 50 divides 1000 exactly."""
    gaps = [50.0] + [1000.0] * 40
    assert jf._folded_base(gaps) == 1000.0, jf._folded_base(gaps)
    # Non-vacuous: 50 fits every gap on its own lattice, and still must not win.
    assert jf._lattice_fit(gaps, 50.0) == 1.0


def test_the_CANDIDATES_ARE_READ_IN_DESCENDING_ORDER_so_a_divisor_never_takes_a_tie():
    """Two anchors make the candidate set unordered, so the loop sorts it. Ascending order would
    hand every tie to the FINEST candidate, which is the submultiple the docstring forbids."""
    gaps = [100.0] * 51 + [4000.0] * 50
    assert jf._folded_base(gaps) == 100.0
    # 50, 25 and 20 all divide both clusters exactly, so each ties the true base at 1.0.
    for divisor in (50.0, 25.0, 20.0):
        assert jf._lattice_fit(gaps, divisor) == 1.0, divisor


def test_the_LOW_ANCHOR_IS_THE_LOWER_QUARTILE_GAP_and_not_the_minimum():
    """The second anchor is a quarter of the way up the sorted gaps, and the assertion pins that index.

    `min` is one gap, and the zero-multiple rule hands any candidate that divides it a strictly better
    count than every coarser one. A quarter is a population statistic, so one early arrival cannot
    move it."""
    gaps = [50.0] * 20 + [40.0] * 7 + [35.0] * 2 + [30.0] + [20.0] + [10.0] * 9
    assert len(gaps) == 40
    assert jf._low_anchor(gaps) == 30.0, jf._low_anchor(gaps)
    # Every neighbouring index names a DIFFERENT gap, so the quarter is what the line above pins.
    ordered = sorted(gaps)
    assert (ordered[40 // 5], ordered[40 // 3], ordered[40 // 2]) == (10.0, 40.0, 50.0)
    assert (ordered[40 // 4 - 1], ordered[40 // 4 + 1]) == (20.0, 35.0)
    assert min(gaps) == 10.0
    # And the input arrives unsorted, so reading it without sorting reads a different gap.
    assert gaps[40 // 4] == 50.0


def test_the_CANDIDATE_LADDER_IS_BOTH_ANCHORS_over_m_1_to_4_COARSEST_FIRST():
    """Both anchors, four rungs each, deduplicated, descending.

    Dropping either anchor, dropping a rung, or sorting ascending each produces a different list, and
    the list is what the fit count below scores."""
    assert jf._candidates(600.0, 400.0) == [600.0, 400.0, 300.0, 200.0, 150.0, 400.0 / 3, 100.0]
    # The 200 appears on BOTH ladders (600/3 and 400/2) and is listed once.
    assert len(jf._candidates(600.0, 400.0)) == 7


def test_the_FIT_TOLERANCE_IS_EXCLUSIVE_AT_ITS_OWN_BOUNDARY():
    """A residual of exactly `FOLD_FIT_TOL * c` is NOT a fit — at that distance the delta sits
    halfway between two rungs of the candidate's own lattice."""
    assert jf.FOLD_FIT_TOL == 0.25
    assert jf._lattice_fit([125.0], 100.0) == 0.0
    assert jf._lattice_fit([124.0], 100.0) == 1.0


def _tie_stream(device, jitter_ms, n=120):
    """One stream shape, parameterised by device, so two devices can carry IDENTICAL numbers."""
    lines = []
    wobble = (0.31, -0.17, 0.23, -0.29, 0.11, -0.37, 0.19, -0.13)
    for i in range(n):
        host_s = i * 0.5 + jitter_ms[i % len(jitter_ms)] / 1000.0
        dev_ns = int(i * 0.5e9 + wobble[i % len(wobble)] * 1e6)
        lines.append(_row(_stamp(host_s), device, "ecg", dev_ns))
    return lines


def test_a_TIE_on_n_frames_KEEPS_THE_SESSION_ALREADY_HELD(tmp_path):
    """🔴 The keeper is `>`, never `>=`: on equal sampling the session already held stays.

    Two sessions of one stream carry the SAME frame count and different jitter. The two existing
    tests either raise the count or lower it, so neither one reads this comparison at the tie, and
    `>=` therefore published the LAST file's jitter as the night's reading for that stream. The
    control below measures both sessions alone, so a tie that stops distinguishing them reds here.
    """
    a_lines = _tie_stream("Polar H10 X", (3, -3))
    b_lines = _tie_stream("Polar H10 X", (11, -11))
    solo_a = tmp_path / "solo_a"
    solo_a.mkdir()
    solo_b = tmp_path / "solo_b"
    solo_b.mkdir()
    _write_night(solo_a, "a", a_lines)
    _write_night(solo_b, "b", b_lines)
    first = jf.night_floor(solo_a)["streams"]["Polar H10 X|ecg"]
    second = jf.night_floor(solo_b)["streams"]["Polar H10 X|ecg"]
    # CONTROL · the two sessions are distinguishable at all, and they tie on the count
    assert first["n_frames"] == second["n_frames"] == 120
    assert second["jitter_ms"] > first["jitter_ms"] + 1.0, (first, second)
    both = tmp_path / "both"
    both.mkdir()
    _write_night(both, "a", a_lines)
    _write_night(both, "b", b_lines)
    kept = jf.night_floor(both)["streams"]["Polar H10 X|ecg"]
    assert kept["jitter_ms"] == first["jitter_ms"], kept


def test_the_file_with_more_MEASURED_gaps_wins_over_the_file_with_more_frames(tmp_path):
    """Heron #20078. File `a` has 300 frames, but each pair of frames shares one host stamp, so it holds
    149 measured gaps. File `b` has 200 frames and 199 measured gaps."""
    paired = [_row(_stamp((i // 2) * 1.0), "Polar H10 X", "ecg", int(i * 0.5e9)) for i in range(300)]
    _write_night(tmp_path, "a", paired)
    _write_night(tmp_path, "b", _tie_stream("Polar H10 X", (3, -3), n=200))
    kept = jf.night_floor(tmp_path)["streams"]["Polar H10 X|ecg"]
    assert (kept["n_frames"], kept["n_measured"]) == (200, 199)


def test_a_TIE_on_jitter_KEEPS_THE_FLOOR_ALREADY_HELD(tmp_path):
    """🔴 The floor is `<`, never `<=`: on an exact tie the first stream stays the night's floor.

    Two devices carry byte-identical arrival numbers, so their readings tie exactly. `test_floor_is
    _min_across_streams` makes the second stream jitterier, so it never reads the comparison at the
    tie, and `<=` therefore named the LAST stream the floor of an unchanged night.
    """
    _write_night(tmp_path, "mix", _tie_stream("Polar H10 X", (3, -3)) + _tie_stream("Verity V", (3, -3)))
    out = jf.night_floor(tmp_path)
    # CONTROL · both streams are read, and they tie exactly
    assert len(out["streams"]) == 2
    assert out["streams"]["Polar H10 X|ecg"]["jitter_ms"] == out["streams"]["Verity V|ecg"]["jitter_ms"]
    assert out["floor"]["stream"] == "Polar H10 X|ecg", out["floor"]


def test_WXT13_the_smallest_gap_lattice_meets_no_zero_multiple_so_multiples_only_scores_every_gap():
    """Shrike 858 S1: the share divides by every delta, and a zero-multiple delta is a miss. Against
    `c = min(deltas)` no delta rounds below one multiple, so the multiples test scores the whole list."""
    import random

    rng = random.Random(858)
    for _ in range(200):
        base = rng.uniform(8.0, 2000.0)
        deltas = [base * rng.randint(1, 9) + rng.uniform(-0.2, 0.2) * base for _ in range(rng.randint(3, 60))]
        c = min(deltas)
        assert all(round(d / c) >= 1 for d in deltas)
    whole = [100.0] * 50 + [200.0] * 10 + [300.0] * 5
    assert jf._lattice_fit(whole, min(whole)) == 1.0, "a stream of whole multiples passes the 0.99 bar"
    twin = [100.0] * 50 + [4000.0] * 51
    assert jf._lattice_fit(twin, 4000.0) == 51 / 101, "the coarse candidate MISSES its 50 short gaps"


# ── U27-3 (Dipper #19466): the floor counts the gaps that the estimate reads ──


def _batches(n_batches, per_batch, drawn, period=1000.0, amp=40.0):
    """`n_batches * per_batch` frames, each batch stamped with ONE host time and +/-`amp` ms of jitter."""
    rows = []
    for i in range(n_batches * per_batch):
        b = i // per_batch
        host = (b * per_batch) * period + (amp if b % 2 else -amp)
        rows.append((host, int(i * period * 1e6) + (0 if drawn else (i * i) % 9973 + 1)))
    return rows


@pytest.mark.parametrize("drawn", [True, False])
def test_a_stream_of_a_few_BATCHES_has_no_jitter_whatever_its_frame_count(drawn):
    """120 frames in 2 batches hold one measured gap. It read as 0 ms and set the night's floor."""
    for n_batches in (1, 2, 3):
        assert jf.stream_jitter(_batches(n_batches, 120 // n_batches, drawn)) is None, n_batches
    r = jf.stream_jitter(_batches(120, 1, drawn))
    assert r is not None and r["device_axis_drawn"] is drawn
    assert (r["n_frames"], r["n_measured"], r["n_coalesced"]) == (120, 119, 0)
    assert r["jitter_ms"] == pytest.approx(80.0, abs=0.01)


def test_the_measured_gap_floor_is_ONE_BELOW_the_frame_floor():
    """`MIN_FRAMES` single frames hold `MIN_FRAMES - 1` gaps and pass. One shared stamp more is refused."""
    rows = _batches(jf.MIN_FRAMES, 1, False)
    r = jf.stream_jitter(rows)
    assert r is not None and r["n_measured"] == jf.MIN_FRAMES - 1
    shared = [*rows[:-1], (rows[-2][0], rows[-1][1])]
    assert jf.stream_jitter(shared) is None


# ── the command names the cause when it read no stream, and a row with an impossible time is dropped ──


def test_the_command_says_WHY_it_has_no_floor(tmp_path, capsys, monkeypatch):
    """Each of these printed "under 100 frames", which sends the reader to look for frames that never lacked."""

    def said(night):
        assert jf.main([str(night)]) == 1
        return capsys.readouterr().out.strip()

    assert said(tmp_path / "none") == "no folder %s — nothing was read" % (tmp_path / "none")
    assert said(tmp_path) == "no *_PMDARRIVAL.csv file in %s — no floor claimable for this night" % tmp_path
    _write_night(tmp_path, "h10", _real_clock_stream()[:20])
    assert "each has under 100 frames" in said(tmp_path)
    for reason in jf.ZONE_REFUSALS:
        monkeypatch.setattr(jf, "night_zone", lambda _d, reason=reason: (None, reason))
        assert said(tmp_path) == (
            "the night refuses its time zone (%s) — no stream was read, no floor claimable" % reason
        )


@pytest.mark.parametrize("stamp", ["2026-13-01T00:00:00.000", "2026-02-30T00:00:00.000", "2026-08-21T25:00:00.000"])
def test_a_row_with_an_impossible_time_is_dropped_and_the_rest_is_read(tmp_path, stamp):
    assert jf._parse_stamp(stamp) is None
    p = tmp_path / "x_PMDARRIVAL.csv"
    p.write_text(
        "Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples;first_sample_idx\n"
        "%s;H10;ecg;1;2;3;\n2026-08-21T21:47:00.915;H10;ecg;5;6;7;\n" % stamp
    )
    assert [ns for _, ns in jf.parse_pmdarrival(p)["H10|ecg"]] == [5]
