# tepna-capture — tests/test_run_sidecar.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The constant-run sidecar: absence-as-value spans recorded BESIDE an optical stream, never into it.
#
# Every test plants a KNOWN span and asserts the exact rows that come back, because the failure this
# file exists to catch is the silent one: a rule that matches nothing emits no rows, and so does a
# clean stream. Only a plant separates "looked and found nothing" from "never looked".
#
# The live rule is `stuck` (constant run >= T_STUCK) and ONLY that, plus `held` classification for
# zero-order-hold streams. `clip` and `collapse` need the whole night (the ring's 199-clip is not an
# encoding extreme; a running median is O(window) on the BLE notification path) and belong to the
# end-of-night back-check — asserted here so a later "why not live too?" edit trips a named test.

import datetime as _dt
import os

import pytest

import writers
from _srcscan import module_source
from writers import (
    BRACKET_VARIED_MIN,
    BRACKET_WINDOW,
    HELD_CONFIRM_WINDOWS,
    HELD_EXIT_SHARE,
    HELD_TOP2_SHARE,
    HELD_WARMUP_RUNS,
    RUN_MIN_BY_STREAM,
    T_STUCK,
    StreamWriter,
    _RunSidecar,
)

T0 = _dt.datetime(2026, 9, 6, 4, 53, 0)


def _phone(i: int, hz: float = 125.0) -> _dt.datetime:
    """Host arrival stamps on the recording's own axis, one sample apart at `hz`."""
    return T0 + _dt.timedelta(seconds=i / hz)


def _rows(path):
    """Data rows only — `#` comments and the header are not rows."""
    return [
        ln.split(";")
        for ln in open(path).read().splitlines()
        if ln and not ln.startswith("#") and not ln.startswith("Phone")
    ]


def _sidecar(p):
    return str(p).rpartition(".")[0] + "RUNS.txt"


def _push(w, v, n, start=0, hz=125.0):
    for k in range(n):
        w.write_ppg(_phone(start + k, hz), 0, 0.0, (v,), 0)
    return start + n


# ── the rule itself ───────────────────────────────────────────────────────────────────────────


def test_a_stuck_run_is_reported_and_a_legitimate_plateau_is_not(tmp_path):
    """A 12,411-sample constant baseline is reported; a 48-sample plateau (the measured p99.99 of
    real 8-bit pleth) is not. This is the whole reason the threshold is 200 and not 5: at any low
    threshold, 7.3 % of legitimate non-sentinel runs are >= 5 and the rule flags real signal."""
    p = tmp_path / "X_PPG.txt"
    w = StreamWriter(str(p), "ppg1", fsync=False)
    i = _push(w, 3, 48)  # p99.99 plateau — MUST NOT be reported
    i = _push(w, 100, 12411, start=i)  # the real 97 s baseline hold — MUST be reported
    i = _push(w, 7, 4, start=i)  # short tail so the long run closes normally
    w.close()

    rows = _rows(_sidecar(p))
    assert len(rows) == 1, rows
    assert rows[0][1] == "channel 0"
    assert (rows[0][2], rows[0][3], rows[0][4]) == ("100", "48", "12411")
    assert rows[0][6] == "1" and rows[0][7] == "stuck"
    assert float(rows[0][5]) == pytest.approx(12410 / 125.0 * 1000.0, abs=1.0)  # 12410 gaps


def test_the_beat_marker_falls_out_without_the_rule_ever_naming_its_value(tmp_path):
    """The O2Ring's 156 marker is a singleton by construction. A value-keyed rule would need editing
    the day the vendor picks another number — and would keep READING as healthy, because a rule that
    matches nothing and a clean stream produce the same empty file."""
    p = tmp_path / "X_PPG.txt"
    w = StreamWriter(str(p), "ppg1", fsync=False)
    i = 0
    for _ in range(50):
        i = _push(w, 156, 1, start=i)
        i = _push(w, 9, 2, start=i)
    w.close()

    assert _rows(_sidecar(p)) == []


def test_a_clean_stream_leaves_an_HONEST_EMPTY_sidecar_not_an_absent_one(tmp_path):
    """No qualifying run => the file EXISTS and says so. An absent file and a file saying "I looked
    and found none" are different claims; only the second is usable evidence."""
    p = tmp_path / "X_PPG.txt"
    w = StreamWriter(str(p), "ppg1", fsync=False)
    for i in range(400):
        w.write_ppg(_phone(i), 0, 0.0, (i % 97,), 0)
    w.close()

    sc = _sidecar(p)
    assert _rows(sc) == []
    body = open(sc).read()
    assert "rule=stuck" in body and f"t_stuck={T_STUCK}" in body
    assert "runs=0 errors=0" in body


def test_an_open_run_at_close_is_flushed_with_closed_0(tmp_path):
    """A span that runs to the end of the recording has an UNKNOWN end, not a missing existence.
    Dropping it would lose exactly the spans that ran out the night."""
    p = tmp_path / "X_PPG.txt"
    w = StreamWriter(str(p), "ppg1", fsync=False)
    _push(w, 3, T_STUCK + 5)
    w.close()

    rows = _rows(_sidecar(p))
    assert len(rows) == 1
    assert rows[0][4] == str(T_STUCK + 5) and rows[0][6] == "0" and rows[0][7] == "stuck"


def test_a_run_straddling_a_flush_is_ONE_run_not_two_pieces(tmp_path):
    """The accumulator must be blind to the write path's periodic flush. If a flush split a run, two
    sub-threshold halves would BOTH vanish and the span would be reported as clean."""
    p = tmp_path / "X_PPG.txt"
    w = StreamWriter(str(p), "ppg1", fsync=False)
    n = T_STUCK + 40
    for i in range(n):
        w.write_ppg(_phone(i), 0, 0.0, (8,), 0)
        if i == n // 2:
            w.flush()  # the event the accumulator must not see
    w.write_ppg(_phone(n), 0, 0.0, (9,), 0)
    w.close()

    rows = _rows(_sidecar(p))
    assert len(rows) == 1, "a flush split the run into sub-threshold pieces"
    assert rows[0][4] == str(n)


# ── which streams, and the zero-order-hold classifier ─────────────────────────────────────────


def test_the_verity_three_column_branch_tracks_each_optical_channel_separately(tmp_path):
    """The Verity goes through the SAME write_ppg (3-column branch), so it gets a sidecar too —
    verified rather than assumed. `ambient` is excluded: a held ambient is not this absence."""
    p = tmp_path / "V_PPG.txt"
    w = StreamWriter(str(p), "ppg", fsync=False)
    n = T_STUCK + 3
    for i in range(n):
        w.write_ppg(_phone(i), 0, 0.0, (4, i % 7, 6), 99)  # ch0/ch2 held, ch1 varies, ambient held
    w.close()

    got = {r[1]: r[4] for r in _rows(_sidecar(p))}
    assert got == {"channel 0": str(n), "channel 2": str(n)}, got


def test_ppg2w_tracks_both_channels_and_ignores_motion(tmp_path):
    p = tmp_path / "X_PPG2W.txt"
    w = StreamWriter(str(p), "ppg2w", fsync=False)
    n = T_STUCK + 2
    for i in range(n):
        w.write_ppg2w(_phone(i), 0, 11, 22, i)  # motion varies every sample
    w.close()

    assert _sidecar(p).endswith("_PPG2WRUNS.txt")
    got = {r[1]: r[4] for r in _rows(_sidecar(p))}
    assert got == {"channel 0": str(n), "channel 1": str(n)}, got


def test_the_rings_lossless_pleth_tracks_its_sample_column_and_ignores_the_beat_flag(tmp_path):
    """`pletha` carried no `RUN_MIN_BY_STREAM` key, so `_runs` was None for the stream and nothing
    watched the ring's lossless waveform for a held run (§∅).

    `beat` feeds nothing, and it is not an exclusion by name. It is a FLAG in its own column, so a
    run of 0s there is the ordinary absence of a marker and never an absence of signal."""
    p = tmp_path / "R_PLETHA.txt"
    w = StreamWriter(str(p), "pletha", fsync=False)
    n = T_STUCK + 2
    for i in range(n):
        w.write_pletha(_phone(i), None, 4096, 0)  # the waveform is held, and so is the flag
    w.close()

    assert _sidecar(p).endswith("_PLETHARUNS.txt")
    got = {r[1]: r[4] for r in _rows(_sidecar(p))}
    assert got == {"sample": str(n)}, got

    q = tmp_path / "R2_PLETHA.txt"
    w2 = StreamWriter(str(q), "pletha", fsync=False)
    for i in range(n):
        w2.write_pletha(_phone(i), None, 4000 + (i % 5), 0)  # the waveform moves, the flag does not
    w2.close()
    assert _rows(_sidecar(q)) == [], "a held beat flag is not a held waveform"
    text = open(_sidecar(q)).read()
    assert "runs=0" in text and f"examined={n}" in text, text  # the DENOMINATOR: it looked


def test_a_zero_order_hold_stream_is_classified_held_and_emits_no_run_rows(tmp_path):
    """The O2Ring ACC updates at 1.5625 Hz and is written at 10 Hz, so ~99.8 % of its runs are length
    6 or 7. Those runs are the SAMPLING CADENCE, not absence. The stream is not excluded by name —
    the shape is measured, so a firmware change that ends the hold starts producing rows by itself."""
    sc = _RunSidecar(str(tmp_path / "A_ACC.txt"), "accraw", T_STUCK)
    for r in range(HELD_WARMUP_RUNS + 5):  # alternate 6/7-sample runs, as measured
        for k in range(6 + (r % 2)):
            sc.feed("X [raw]", r, _phone(r * 7 + k, hz=10.0))
    sc.close()

    body = open(sc.path).read()
    assert sc.klass["X [raw]"] == "held"
    assert "class=held" in body and "top2=6,7" in body
    assert _rows(sc.path) == []


def test_a_varying_stream_is_classified_variable_and_its_warmup_rows_are_KEPT(tmp_path):
    """The verdict is taken over a warm-up window, so rows found during it are buffered rather than
    guessed at. A `variable` verdict must release them — dropping them would lose the very spans
    that occurred at the start of a night."""
    sc = _RunSidecar(str(tmp_path / "B_PPG.txt"), "ppg1", 4)
    sc.feed("channel 0", 5, _phone(0))
    for k in range(9):  # one long run inside the warm-up window
        sc.feed("channel 0", 5, _phone(1 + k))
    for r in range(HELD_WARMUP_RUNS + 2):  # then varied lengths => not a hold
        for k in range(1 + (r % 5)):
            sc.feed("channel 0", 100 + r, _phone(50 + r * 5 + k))
    sc.close()

    assert sc.klass["channel 0"] == "variable"
    assert any(r[4] == "10" for r in _rows(sc.path)), "the warm-up run was dropped"


def test_the_class_verdict_is_stamped_with_when_it_was_taken(tmp_path):
    """A warm-up verdict is a claim about the START of a recording. It is stamped with the run count
    it was decided at so a reader can see it is a window verdict, not a whole-night one."""
    sc = _RunSidecar(str(tmp_path / "C_ACC.txt"), "accraw", T_STUCK)
    for r in range(HELD_WARMUP_RUNS):
        for k in range(6 + (r % 2)):
            sc.feed("X [raw]", r, _phone(r * 7 + k, hz=10.0))
    sc.close()
    assert f"decided_at={HELD_WARMUP_RUNS}runs" in open(sc.path).read()
    assert f"held_top2_share={HELD_TOP2_SHARE}" in open(sc.path).read()


# ── the seam, ownership, and failure isolation ────────────────────────────────────────────────


def test_emit_run_is_the_ONE_seam_and_names_the_rule_that_found_the_span(tmp_path):
    """A back-check detector (clip/collapse/rail-run) writes through this same call, so every span in
    the corpus lands in ONE file shape with its rule in its own column. A second writer would be a
    second shape to reconcile later."""
    sc = _RunSidecar(str(tmp_path / "D_PPG.txt"), "ppg1", T_STUCK)
    sc.klass["channel 0"] = "variable"  # past the warm-up
    sc.emit_run("channel 0", 199, 40, 900, 7200.0, 1, "clip", T0)
    sc.close()

    rows = _rows(sc.path)
    assert len(rows) == 1
    # The ninth field is the BRACKET (D5, 2026-09-19). A back-check row arrives with no live neighbourhood,
    # so both sides are `unavailable` — not examined — never a guessed class.
    assert rows[0][1:] == ["channel 0", "199", "40", "900", "7200.0", "1", "clip", "unavailable/unavailable", "none"]


def test_clip_and_collapse_are_NOT_computed_live(tmp_path):
    """Asserted so a later "add them to the writer" edit trips a test that names the reason: the
    ring's 199-clip is not an encoding extreme (so "at the range extreme" is a whole-night property),
    and collapse needs a running median — O(window) per sample on the BLE notification path, where
    the failure mode is dropped notifications, i.e. losing the recording to describe it better."""
    src = module_source("writers.py")
    body = src[src.index("class _RunSidecar") : src.index("class StreamWriter")]
    assert "median" not in body
    assert '"clip"' not in body and "'clip'" not in body


def test_the_sidecar_is_in_paths_so_a_pruned_session_cannot_orphan_it(tmp_path):
    """§C8: a writer-owned file the pruner cannot see becomes an orphan — measured as 4 orphan RR
    files in one day. The sidecar is a THIRD owned file."""
    p = tmp_path / "X_PPG.txt"
    w = StreamWriter(str(p), "ppg1", fsync=False)
    w.write_ppg(_phone(0), 0, 0.0, (1,), 0)
    assert _sidecar(p) in w.paths
    w.discard()
    assert not os.path.exists(_sidecar(p)), "discard() left the sidecar behind"


def test_a_sidecar_write_failure_is_ISOLATED_from_the_sample_stream_and_COUNTED(tmp_path):
    """The recording must survive a broken sidecar — and the isolation must not be SILENT, because a
    swallowed exception and a clean run produce the same empty file."""
    p = tmp_path / "X_PPG.txt"
    w = StreamWriter(str(p), "ppg1", fsync=False)

    class _Boom:
        def write(self, *_a, **_k):
            raise OSError("sidecar disk gone")

        def close(self):
            pass

    w._runs._fh = _Boom()
    n = T_STUCK + 2
    for i in range(n):
        w.write_ppg(_phone(i), 0, 0.0, (1,), 0)  # must not raise
    w.write_ppg(_phone(n), 0, 0.0, (2,), 0)  # closes the run -> write -> raises
    w.close()

    assert w._runs.errors > 0, "isolation was silent — a swallowed failure must be counted"
    assert w.rows == n + 1  # the recording itself is untouched
    assert len(open(p).read().splitlines()) == n + 2  # header + every row


def test_a_sidecar_that_cannot_be_opened_does_not_stop_the_capture(tmp_path, monkeypatch):
    """The recording is P0; a note about it is not."""
    real_open = open
    p = tmp_path / "X_PPG.txt"

    def _fail_on_sidecar(path, *a, **k):
        if str(path).endswith("RUNS.txt"):
            raise OSError("read-only fs")
        return real_open(path, *a, **k)

    monkeypatch.setattr("builtins.open", _fail_on_sidecar)
    w = StreamWriter(str(p), "ppg1", fsync=False)
    monkeypatch.undo()
    for i in range(20):
        w.write_ppg(_phone(i), 0, 0.0, (1,), 0)
    w.close()

    assert w._runs.errors == 1
    assert w.rows == 20


def test_the_threshold_has_ONE_source_that_the_file_itself_reports(tmp_path):
    """The FILE must carry the value that produced its rows — a default can move after the night was
    recorded, and a consumer recomputing with today's number would then disagree with the file.

    ⚠️ THIS USED TO ASSERT `set(RUN_MIN_BY_STREAM.values()) == {T_STUCK}` — that every stream shares one
    threshold. That was true only incidentally, and it convicted the first stream to need its own: the
    H10's ECG, whose 30 is derived from a distribution `T_STUCK` does not describe (196 M samples; see
    `writers.ECG_RUN_MIN`). The requirement in the sentence above is per-stream and always was, so it is
    now asserted per stream — which is also strictly stronger, because it checks every stream's file
    rather than one PPG file plus a set."""
    for stream, expect in RUN_MIN_BY_STREAM.items():
        q = tmp_path / f"{stream}_X.txt"
        w = StreamWriter(str(q), stream, fsync=False)
        w.close()
        body = open(_sidecar(q)).read()
        assert f"min_run={expect}" in body, f"{stream}: file must report the threshold that made its rows"
        assert f"t_stuck={T_STUCK}" in body, f"{stream}: the shared constant is still reported for context"


def test_a_HELD_channel_that_gets_stuck_still_reports_it_at_EOF(tmp_path):
    """The measured normal shape of this failure: every non-sentinel run >= 200 over 3.16 M real
    samples was the LAST run in its file. So the row is (a) unclosed and (b) on a channel that may
    already be classified — and a `held` class must not hide it. The ring's ACC repeats each sample
    6-7x by design; 200 identical samples is 20 s of one triplet, which is the failure."""
    sc = _RunSidecar(str(tmp_path / "E_ACC.txt"), "accraw", T_STUCK)
    for r in range(HELD_WARMUP_RUNS + 2):  # establish the hold class first
        for k in range(6 + (r % 2)):
            sc.feed("X [raw]", r, _phone(r * 7 + k, hz=10.0))
    assert sc.klass["X [raw]"] == "held"
    base = (HELD_WARMUP_RUNS + 2) * 7
    for k in range(T_STUCK + 50):  # then the stream sticks, and never recovers
        sc.feed("X [raw]", 4242, _phone(base + k, hz=10.0))
    sc.close()

    rows = [r for r in _rows(sc.path) if r[7] == "stuck"]
    assert len(rows) == 1, "a held channel suppressed a genuine stuck run"
    assert rows[0][2] == "4242" and rows[0][4] == str(T_STUCK + 50)
    assert rows[0][6] == "0", "the run ended at EOF and must be reported unclosed"


def test_emit_run_on_a_closed_sidecar_is_a_no_op(tmp_path):
    """A back-check detector may hold a reference past teardown. Writing there must not raise."""
    sc = _RunSidecar(str(tmp_path / "F_PPG.txt"), "ppg1", T_STUCK)
    sc.close()
    sc.emit_run("channel 0", 1, 0, 999, 1.0, 1, "pinned", T0)  # must not raise
    assert sc._fh is None


def test_a_held_channel_still_suppresses_rows_BELOW_the_stuck_threshold(tmp_path):
    """The other half of the unconditional-emit rule: a `held` channel's ordinary cadence runs — the
    ones a back-check rule might report at a lower threshold — stay suppressed. Only >= T_STUCK is
    unconditional, because only that length cannot be the cadence."""
    sc = _RunSidecar(str(tmp_path / "G_ACC.txt"), "accraw", T_STUCK)
    for r in range(HELD_WARMUP_RUNS + 2):
        for k in range(6 + (r % 2)):
            sc.feed("X [raw]", r, _phone(r * 7 + k, hz=10.0))
    assert sc.klass["X [raw]"] == "held"
    sc.emit_run("X [raw]", 5, 10, 7, 700.0, 1, "pinned", T0)  # cadence-length, from a detector
    sc.close()
    assert [r for r in _rows(sc.path) if r[7] == "pinned"] == []


def test_rows_buffered_before_any_verdict_are_RELEASED_at_close(tmp_path):
    """A channel that never reaches the warm-up count still has its buffered rows written, marked
    `undecided`. Withholding them would silently lose spans on exactly the quietest recordings."""
    sc = _RunSidecar(str(tmp_path / "H_PPG.txt"), "ppg1", T_STUCK)
    sc.emit_run("channel 0", 7, 3, 40, 320.0, 1, "pinned", T0)  # below T_STUCK, no verdict yet
    assert _rows(sc.path) == [], "row was written before the class was known"
    sc.close()

    rows = _rows(sc.path)
    assert len(rows) == 1 and rows[0][7] == "pinned"
    assert "class=undecided" in open(sc.path).read()


def test_a_failure_while_writing_the_closing_comments_is_counted(tmp_path):
    """The trailer says whether the census is complete, so a failure writing IT must not read as a
    clean finish."""
    sc = _RunSidecar(str(tmp_path / "I_PPG.txt"), "ppg1", T_STUCK)
    sc.feed("channel 0", 1, _phone(0))

    class _BoomOnClose:
        def write(self, *_a, **_k):
            raise OSError("gone at teardown")

        def close(self):
            pass

    sc._fh = _BoomOnClose()
    sc.close()
    assert sc.errors > 0


def test_a_sidecar_close_that_raises_is_logged_not_swallowed(tmp_path, caplog):
    """`_RunSidecar.close` handles its own IO errors, so an exception reaching StreamWriter means
    something unexpected — it is logged rather than resumed past."""
    p = tmp_path / "J_PPG.txt"
    w = StreamWriter(str(p), "ppg1", fsync=False)

    class _Exploding:
        path = "x"

        def close(self):
            raise RuntimeError("unexpected")

    w._runs = _Exploding()
    with caplog.at_level("WARNING"):
        w.close()
    assert "run sidecar close failed" in caplog.text


def test_a_span_split_by_an_isolated_marker_is_ONE_span_not_two_fragments(tmp_path):
    """22 % of raw zero runs in the corpus are one event split by an annotation sample the device
    injects mid-span. At T_STUCK this is not cosmetic: two 150-sample halves are BOTH below the
    threshold, so an unmerged span vanishes entirely."""
    p = tmp_path / "K_PPG.txt"
    w = StreamWriter(str(p), "ppg1", fsync=False)
    i = _push(w, 0, 150)
    i = _push(w, 156, 1, start=i)  # the isolated marker, mid-span
    i = _push(w, 0, 150, start=i)
    i = _push(w, 44, 5, start=i)  # a real change of level closes the span
    w.close()

    rows = _rows(_sidecar(p))
    assert len(rows) == 1, f"span was emitted as fragments: {rows}"
    assert rows[0][2] == "0"
    assert rows[0][3] == "0"  # the span starts where the FIRST fragment did
    assert rows[0][4] == "301", "n must span the whole event including the interrupting sample"


def test_a_REAL_sample_inside_a_span_is_never_merged_over(tmp_path):
    """The sidecar's claim is NOT MEASURED. A sample of value 1 or 2 inside a zero run WAS measured,
    so merging over it fabricates absence — the mirror image of the fabricated zero this file exists
    to record. Only DECLARED annotation values (rows the device inserts) may be spanned.

    An earlier draft merged across a short run of any value, on the argument that a value-keyed rule
    rots when the vendor changes its marker. That is a real risk and it is answered by making the
    annotation set a PARAMETER (below), not by loosening what the file asserts."""
    p = tmp_path / "L_PPG.txt"
    w = StreamWriter(str(p), "ppg1", fsync=False)
    i = _push(w, 0, 150)
    i = _push(w, 2, 3, start=i)  # a REAL low sample, not an inserted annotation
    i = _push(w, 0, 150, start=i)
    i = _push(w, 44, 5, start=i)
    w.close()

    assert _rows(_sidecar(p)) == [], "a measured sample was merged over, fabricating absence"


def test_the_annotation_set_is_a_PARAMETER_not_a_literal_in_the_rule(tmp_path):
    """Portability without a value-keyed detector: a device that changes its marker changes one
    declared constant. The merge itself never names a value, and a stream that declares NO
    annotations never merges at all."""
    from writers import ANNOTATIONS_BY_STREAM, _ANNOTATION_GAP_MAX
    import oxyii

    assert ANNOTATIONS_BY_STREAM["ppg1"] == frozenset({oxyii.PPG_BEAT_MARKER})
    assert ANNOTATIONS_BY_STREAM["ppg"] == frozenset()  # Verity inserts nothing
    assert ANNOTATIONS_BY_STREAM["acc"] == frozenset()

    # A stream with an empty annotation set does not merge, even across a marker-shaped interruption.
    p = tmp_path / "L2_PPG.txt"
    w = StreamWriter(str(p), "ppg", fsync=False)
    n = 150
    for k in range(n):
        w.write_ppg(_phone(k), 0, 0.0, (0, 0, 0), 0)
    w.write_ppg(_phone(n), 0, 0.0, (oxyii.PPG_BEAT_MARKER,) * 3, 0)
    for k in range(n):
        w.write_ppg(_phone(n + 1 + k), 0, 0.0, (0, 0, 0), 0)
    w.write_ppg(_phone(2 * n + 1), 0, 0.0, (44, 44, 44), 0)
    w.close()

    assert _rows(_sidecar(p)) == [], "a stream declaring no annotations merged anyway"

    # And the declared set travels in the file, so a recompute uses the set that produced the rows.
    body = open(_sidecar(p)).read()
    assert "annotations=none" in body
    assert f"merge_gap_max={_ANNOTATION_GAP_MAX}" in body


def test_an_interruption_LONGER_than_the_bound_does_not_merge(tmp_path):
    """The gap bound is what stops the merge joining two genuinely separate events. Above it the
    fragments stand alone — and at T_STUCK that means they are simply not reported."""
    p = tmp_path / "M_PPG.txt"
    w = StreamWriter(str(p), "ppg1", fsync=False)
    i = _push(w, 0, 150)
    i = _push(w, 156, 9, start=i)  # 9 > _ANNOTATION_GAP_MAX = 8
    i = _push(w, 0, 150, start=i)
    i = _push(w, 44, 5, start=i)
    w.close()

    assert _rows(_sidecar(p)) == []


def test_a_short_run_that_does_NOT_resume_the_held_value_is_not_merged_in(tmp_path):
    """A held span, then a short run, then a DIFFERENT value: the short run was ordinary signal, not
    a gap. Merging it would manufacture a span across a real change of level."""
    p = tmp_path / "N_PPG.txt"
    w = StreamWriter(str(p), "ppg1", fsync=False)
    i = _push(w, 0, T_STUCK + 10)
    i = _push(w, 5, 2, start=i)  # short, but the next value is not 0
    i = _push(w, 90, 30, start=i)
    w.close()

    rows = _rows(_sidecar(p))
    assert len(rows) == 1
    assert rows[0][2] == "0" and rows[0][4] == str(T_STUCK + 10), "the short run was absorbed"


def test_a_quantised_clean_sine_yields_ZERO_spans(tmp_path):
    """The negative control real data cannot supply: a signal that is unambiguously healthy. If this
    ever emits a row, the rule is flagging physiology — and on real files that failure is invisible,
    because a flagged clean night and a genuinely bad night both just produce rows."""
    import math

    p = tmp_path / "O_PPG.txt"
    w = StreamWriter(str(p), "ppg1", fsync=False)
    for i in range(20000):  # ~160 s at 125 Hz, 8-bit, ~1.2 Hz pulse on a 100 baseline
        v = int(round(100 + 8 * math.sin(2 * math.pi * 1.2 * i / 125.0)))
        w.write_ppg(_phone(i), 0, 0.0, (v,), 0)
    w.close()

    assert _rows(_sidecar(p)) == [], "the rule flagged a clean quantised sine"


def test_the_comment_line_publishes_EVERY_parameter_that_shaped_the_rows(tmp_path):
    """The file must reproduce itself: a consumer recomputing these spans reads the parameters that
    PRODUCED them, not whatever the defaults have moved to since. A parameter that changes behaviour
    and is not published is a silent divergence between the file and its re-derivation."""
    from writers import _ANNOTATION_GAP_MAX

    p = tmp_path / "P_PPG.txt"
    w = StreamWriter(str(p), "ppg1", fsync=False)
    i = _push(w, 0, 120)
    i = _push(w, 156, 1, start=i)
    i = _push(w, 0, 120, start=i)
    i = _push(w, 44, 5, start=i)
    w.close()

    body = open(_sidecar(p)).read()
    for token in (
        f"t_stuck={T_STUCK}",
        f"merge_gap_max={_ANNOTATION_GAP_MAX}",
        f"held_warmup={HELD_WARMUP_RUNS}",
        f"held_top2_share={HELD_TOP2_SHARE}",
        f"held_exit_share={HELD_EXIT_SHARE}",
        f"held_confirm={HELD_CONFIRM_WINDOWS}",
    ):
        assert token in body, f"missing {token}"
    assert "merges=1" in body, "the merge count is not reported"


def test_a_recording_that_ends_ON_an_annotation_row_still_reports_the_span(tmp_path):
    """The last thing in the file is the marker itself, so the merge candidate is still pending at
    teardown. The span before it must not be lost to the pipeline, and the marker run itself is a
    run: both are resolved at close."""
    p = tmp_path / "Q_PPG.txt"
    w = StreamWriter(str(p), "ppg1", fsync=False)
    i = _push(w, 0, T_STUCK + 20)
    _push(w, 156, 1, start=i)  # recording ends here, mid-merge-decision
    w.close()

    rows = _rows(_sidecar(p))
    assert len(rows) == 1
    assert rows[0][2] == "0" and rows[0][4] == str(T_STUCK + 20)
    assert rows[0][6] == "1", "the span ended when the marker began, so it is closed"


def test_a_channel_with_BOTH_buffered_rows_and_runs_is_released_once(tmp_path):
    """A channel can reach close both ways — buffered seam rows and its own run history. It must be
    marked and released exactly once, not twice."""
    sc = _RunSidecar(str(tmp_path / "R_PPG.txt"), "ppg1", T_STUCK)
    sc.feed("channel 0", 1, _phone(0))
    sc.feed("channel 0", 2, _phone(1))  # a real run, so the channel is in the histogram
    sc.emit_run("channel 0", 9, 0, 40, 320.0, 1, "pinned", T0)  # and in the buffer
    sc.close()

    body = open(sc.path).read()
    assert body.count("reason=too-few-runs") == 1, "the channel was released twice"
    assert len([r for r in _rows(sc.path) if r[7] == "pinned"]) == 1


def test_a_failure_closing_the_sidecar_handle_is_counted(tmp_path):
    """Even the final `close()` can fail on a dying disk. It is counted, not swallowed — `errors`
    is what tells a reader the census is incomplete."""
    sc = _RunSidecar(str(tmp_path / "S_PPG.txt"), "ppg1", T_STUCK)

    class _BoomOnHandleClose:
        def write(self, *_a, **_k):
            pass

        def close(self):
            raise OSError("dying disk")

    sc._fh = _BoomOnHandleClose()
    sc.close()
    assert sc.errors > 0


def test_the_write_paths_guard_against_a_stream_that_has_no_sidecar(tmp_path):
    """`write_ppg`/`write_ppg2w` are reachable on a writer whose stream is absent from
    RUN_MIN_BY_STREAM. The guard is what keeps that a normal write rather than an AttributeError,
    and it is asserted here rather than left to be incidentally covered by the streams that DO have
    a sidecar — an incidentally-covered guard stops being tested the day its caller changes."""
    # `ecg` was this test's exemplar until 2026-09-24, when it gained a run rule of its own. The
    # exemplar has to be a stream that genuinely has none, or the guard goes untested while the test
    # keeps passing — so it is chosen FROM the live tables rather than named, and the choice is
    # asserted, which means this cannot rot into vacuity the next time a stream joins.
    _no_sidecar = sorted(set(StreamWriter.HEADERS) - set(RUN_MIN_BY_STREAM))
    assert _no_sidecar, "every stream now has a sidecar — this guard has no case left to test"
    p = tmp_path / f"T_{_no_sidecar[0]}.txt"
    w = StreamWriter(str(p), _no_sidecar[0], fsync=False)
    assert w._runs is None
    w.write_ppg(_phone(0), 0, 0.0, (1,), 0)  # must not raise
    w.write_ppg2w(_phone(1), 0, 11, 22, 3)
    w.write_acc(_phone(2), None, 0.0, 1, 2, 3)  # ACC feeds the sidecar too, so it needs the guard
    w.write_ecg(_phone(3), 1_000_000, 0.0, -25)  # and ECG since 2026-09-24, for the same reason
    w.write_pletha(_phone(4), None, 4096, 0)  # and the ring's pleth since 2026-12-02, likewise
    w.close()

    assert not os.path.exists(_sidecar(p))
    assert w.rows == 5, "one row per write above — the guard skips the sidecar, never the row"


def test_a_failure_DURING_feed_is_isolated_from_the_live_write_path(tmp_path):
    """The isolation that matters at 3am: a sidecar write that raises while SAMPLES ARE ARRIVING must
    not propagate into the writer, because `feed` is called from the BLE notification path.

    Distinct from the teardown case: an earlier test asserted `errors > 0` after a failing sidecar and
    passed — but the exception was raised during `close()` and caught by a different handler, so
    `feed`'s own guard was never executed. `errors > 0` was true via a path the test did not intend,
    which is why the assertion has to be about WHERE the failure happened, not just that it counted."""
    p = tmp_path / "U_PPG.txt"
    w = StreamWriter(str(p), "ppg1", fsync=False)
    i = _push(w, 1, T_STUCK + 2)  # a span worth reporting, held pending a merge decision
    i = _push(w, 2, 5, start=i)  # a short non-annotation run: the span is now flushable

    class _Boom:
        def write(self, *_a, **_k):
            raise OSError("disk gone mid-stream")

        def close(self):
            pass

    w._runs._fh = _Boom()
    before = w._runs.errors
    # Closes the short run -> the span is emitted into `_pending` -> BRACKET_WINDOW samples later its
    # after-side is known and the row is WRITTEN, still from inside feed() -> raises there. (D5 moved the
    # write from run-close to window-complete; the isolation property is about the same code path.)
    _push(w, 3, writers.BRACKET_WINDOW + 1, start=i)
    assert w._runs.errors > before, "feed's own guard never ran"

    for k in range(10):  # and the stream keeps recording afterwards
        w.write_ppg(_phone(500 + k), 0, 0.0, (9,), 0)
    w.close()

    assert w.rows == T_STUCK + 2 + 5 + writers.BRACKET_WINDOW + 1 + 10
    assert len(open(p).read().splitlines()) == w.rows + 1  # header + every sample row


def test_the_sidecar_publishes_WHAT_IT_EXAMINED_not_only_what_it_found(tmp_path):
    """`runs=0` cannot distinguish "read 66,535 samples and found nothing" from "was never fed one".

    Those are the same bytes and opposite facts, and the second SHIPPED: `acc`/`accraw` were in
    RUN_MIN_BY_STREAM, so every ACC stream got a sidecar reading `rule=stuck … runs=0` while
    `write_acc` never called `feed`. Writing the empty file is the whole point — it means "looked" —
    and the version that could not prove it looked went out anyway. This is the mechanism that makes
    the two different bytes; the comment that used to assert the distinction was not one."""
    fed = tmp_path / "F_ACCRAW.txt"
    w = StreamWriter(str(fed), "accraw", fsync=False)
    for i in range(30):
        w.write_acc(_phone(i, hz=10.0), None, 0.0, 1, 2, 3)
    w.close()
    fed_body = open(_sidecar(fed)).read()

    never = tmp_path / "N_ACCRAW.txt"
    StreamWriter(str(never), "accraw", fsync=False).close()
    never_body = open(_sidecar(never)).read()

    assert "runs=0" in fed_body and "runs=0" in never_body  # indistinguishable before this
    assert "examined=90 channels=3" in fed_body
    assert "examined=0 channels=0" in never_body
    assert fed_body != never_body, "an unfed sidecar is still byte-identical to an examined one"


def test_each_channel_reports_what_IT_examined(tmp_path):
    """Per channel, so a stream that feeds two of three axes is visible as exactly that."""
    p = tmp_path / "P_ACCRAW.txt"
    w = StreamWriter(str(p), "accraw", fsync=False)
    for i in range(12):
        w.write_acc(_phone(i, hz=10.0), None, 0.0, 1, 2, 3)
    w.close()
    body = open(_sidecar(p)).read()
    assert body.count("examined=12 ") == 3, body


# ── the classifier was INVERTED; these are built from the 2026-09-15 night, not from an ideal ──────
# The pre-existing hold test above feeds a PERFECTLY alternating 6/7 stream, so its share is 1.000 and
# it passes under both the broken and the fixed criterion. That is why the inversion survived: the
# fixture expressed an idealised hold, while the real one jitters. Every number below is measured.


def test_INVERSION_a_never_repeating_stream_is_NOT_held(tmp_path):
    """Verity PPG, 2026-09-15 night: `mean_run=1.00 top2=1,2 share=1.000 class=held` over 1,286,760
    samples per channel — the classifier called the MOST VARIABLE POSSIBLE signal a hold.

    A run of length 1 is one sample, so it is not a repetition, so the stream cannot be a hold however
    concentrated its run lengths are. `held` would suppress the warm-up spans the sidecar exists for."""
    sc = _RunSidecar(str(tmp_path / "V_PPG.txt"), "ppg", T_STUCK)
    for r in range(HELD_WARMUP_RUNS + 5):
        sc.feed("channel 0", r, _phone(r, hz=55.0))  # every value differs => every run length 1
    sc.close()

    body = open(sc.path).read()
    assert sc.klass["channel 0"] == "variable", "a stream that never repeats is not a hold"
    # ANTI-VACUITY: the share test alone still SAYS hold — proving the new guard is what rejects it,
    # not some incidental difference in the feed.
    assert "share=1.000" in body, "the concentration test still scores this a perfect 1.000"


def test_INVERSION_a_real_jittering_hold_IS_held(tmp_path):
    """O2Ring accraw, same night: `top2=6,7 share=0.906 class=variable` — the 6-7x hold the design
    brief documents ("repeats each sample 6-7x BY DESIGN") was found correctly and then REJECTED,
    missing the old 0.95 threshold by 0.044 because a real hold's ratio jitters."""
    sc = _RunSidecar(str(tmp_path / "A_ACCRAW.txt"), "accraw", T_STUCK)
    n = HELD_WARMUP_RUNS + 5
    for r in range(n):
        ln = (6 + (r % 2)) if (r % 16) else (5 + 3 * (r % 2))  # ~88% on {6,7}, rest on {5,8}
        for k in range(ln):
            sc.feed("X [raw]", r, _phone(r * 8 + k, hz=10.0))
    sc.close()

    body = open(sc.path).read()
    assert sc.klass["X [raw]"] == "held", "a 6-7x zero-order hold is exactly what `held` is for"
    assert "top2=6,7" in body
    # The measured share must sit in the band that the OLD threshold rejected — otherwise this test
    # would pass against the unfixed code and prove nothing.
    share = float(body.split("share=")[1].split()[0])
    assert 0.85 <= share < 0.95, f"share {share} must be in the band 0.95 rejected and 0.85 accepts"


def test_INVERSION_a_mostly_non_repeating_stream_is_NOT_held(tmp_path):
    """H10 ACC, same night: `mean_run=1.24 top2=1,2 share=0.969 class=held`. Its dominant run length
    is 1, so it fails the repetition guard even though its share clears both thresholds."""
    sc = _RunSidecar(str(tmp_path / "H_ACC.txt"), "acc", T_STUCK)
    for r in range(HELD_WARMUP_RUNS + 5):
        for k in range(1 + (1 if r % 4 == 0 else 0)):  # mostly 1, occasionally 2 => mean ~1.25
            sc.feed("X [mg]", r, _phone(r * 2 + k, hz=200.0))
    sc.close()

    assert sc.klass["X [mg]"] == "variable", "mean run 1.25 is not a zero-order hold"


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# BRACKETING — owner ruling D5, 2026-09-19: emit the measurement, name nothing (LIVE-TESTS-2026-09-19-PM-RESULT)
# ══════════════════════════════════════════════════════════════════════════════════════════════════


def _pleth(n, seed=7):
    """A varied signal: n samples cycling through >= 20 distinct values (a synthetic pleth)."""
    return [80 + ((seed * k * 7) % 40) for k in range(n)]


def _feed_seq(sc, seq, channel="channel 0", t0=None):
    t0 = t0 or _dt.datetime(2026, 9, 19, 18, 40, 49)
    for k, v in enumerate(seq):
        sc.feed(channel, v, t0 + _dt.timedelta(milliseconds=8 * k))


def test_bracket_side_is_pure_and_distinguishes_UNAVAILABLE_from_FLAT():
    """`unavailable` = no complete window to examine; `flat` = examined and quiet. Different facts,
    different values — §∅ at the class level. A window one sample short is unavailable, not flat."""
    W = writers.BRACKET_WINDOW
    assert writers.bracket_side(None) == "unavailable"
    assert writers.bracket_side([]) == "unavailable"
    assert writers.bracket_side([100] * (W - 1)) == "unavailable"
    assert writers.bracket_side([100] * W) == "flat"
    assert writers.bracket_side(_pleth(W)) == "varied"
    assert writers.bracket_side(list(range(19)) * (W // 19 + 1))[:0] == ""  # sanity: callable
    assert writers.bracket_side([k % 19 for k in range(W)]) == "flat"  # 19 distinct < 20
    assert writers.bracket_side([k % 20 for k in range(W)]) == "varied"  # 20 distinct = varied


def test_a_span_with_pulsatile_signal_on_BOTH_sides_is_varied_varied(tmp_path):
    """The evening capture's flashlight/occlusion shape: worn → flat 100 for >= T_STUCK → worn. Both
    sides examined and varied; the row says so and asserts nothing about fingers."""
    W = writers.BRACKET_WINDOW
    sc = writers._RunSidecar(str(tmp_path / "x_PPG.txt"), "ppg1", T_STUCK)
    _feed_seq(sc, _pleth(W + 50) + [100] * (T_STUCK + 10) + _pleth(W + 50, seed=11))
    sc.close()
    rows = [r for r in _rows(sc.path) if r[7] == "stuck"]
    assert [(r[2], r[4], r[8]) for r in rows] == [("100", str(T_STUCK + 10), "varied/varied")]


def test_a_span_at_FILE_START_is_unavailable_before(tmp_path):
    """The ring streams 100 from connect until a finger registers (30 of 164 corpus runs). No window
    before it existed, so `before` is unavailable — not flat, not varied."""
    W = writers.BRACKET_WINDOW
    sc = writers._RunSidecar(str(tmp_path / "x_PPG.txt"), "ppg1", T_STUCK)
    _feed_seq(sc, [100] * (T_STUCK + 5) + _pleth(W + 50))
    sc.close()
    rows = [r for r in _rows(sc.path) if r[7] == "stuck"]
    assert [(r[2], r[8]) for r in rows] == [("100", "unavailable/varied")]


def test_a_span_that_runs_to_the_END_is_unavailable_after_NOT_flat(tmp_path):
    """The load-bearing distinction. A span still open at close() has no after-side — the recording
    ended first. It must read `unavailable`, and a span whose after-side WAS examined and quiet must
    read `flat`; the two can never share a value."""
    W = writers.BRACKET_WINDOW
    sc = writers._RunSidecar(str(tmp_path / "eof_PPG.txt"), "ppg1", T_STUCK)
    _feed_seq(sc, _pleth(W + 50) + [100] * (T_STUCK + 10))
    sc.close()
    rows = [r for r in _rows(sc.path) if r[7] == "stuck"]
    assert [(r[2], r[6], r[8]) for r in rows] == [("100", "0", "varied/unavailable")]

    sc2 = writers._RunSidecar(str(tmp_path / "quiet_PPG.txt"), "ppg1", T_STUCK)
    # after the span: a DIFFERENT quiet level (99) for a full window — examined, and flat
    _feed_seq(sc2, _pleth(W + 50) + [100] * (T_STUCK + 10) + [99] * (W + 5))
    sc2.close()
    rows2 = [r for r in _rows(sc2.path) if r[7] == "stuck"]
    # The 99-run is itself a reportable span (>= T_STUCK) that ran to EOF, so its own row follows. Its
    # BEFORE window (375 samples) is the 210-sample 100-span plus 165 pleth samples → `varied`, by the
    # definition and not by intent — the window is what it is; its AFTER is EOF → `unavailable`.
    assert [(r[2], r[4], r[8]) for r in rows2] == [
        ("100", str(T_STUCK + 10), "varied/flat"),
        ("99", str(W + 5), "varied/unavailable"),
    ]


def test_the_row_is_HELD_until_its_after_window_arrives_then_written_from_feed(tmp_path):
    """Live, the after-side is unknown at run close. The row must not be written early with a guessed
    class: it appears only once BRACKET_WINDOW further samples have been fed, and then with the class
    those samples earned."""
    W = writers.BRACKET_WINDOW
    sc = writers._RunSidecar(str(tmp_path / "x_PPG.txt"), "ppg1", T_STUCK)
    _feed_seq(sc, _pleth(W + 50) + [100] * (T_STUCK + 10))
    tail = _pleth(W, seed=3)
    t0 = _dt.datetime(2026, 9, 19, 19, 0, 0)
    for k, v in enumerate(tail[:-1]):
        sc.feed("channel 0", v, t0 + _dt.timedelta(milliseconds=8 * k))
    sc._fh.flush()
    assert [r for r in _rows(sc.path) if r[7] == "stuck"] == []  # one sample short: still held
    sc.feed("channel 0", tail[-1], t0 + _dt.timedelta(seconds=3))
    sc._fh.flush()
    rows = [r for r in _rows(sc.path) if r[7] == "stuck"]
    assert [(r[2], r[8]) for r in rows] == [("100", "varied/varied")]
    sc.close()


def test_annotation_markers_are_NOT_counted_in_either_window(tmp_path):
    """The ring's 156 beat marker is an annotation, not a sample. A quiet window peppered with markers
    is still flat; the merged span across a marker still gets its before-class."""
    W = writers.BRACKET_WINDOW
    sc = writers._RunSidecar(str(tmp_path / "x_PPG.txt"), "ppg1", T_STUCK, annotations=frozenset({156}))
    # "quiet" = fewer than 20 distinct values but NOT a constant run (a constant 414 would itself be a
    # reportable span, which a first draft of this fixture accidentally created): 19 values cycling,
    # with a marker every 50 samples.
    quiet = []
    for k in range(W + 40):
        quiet.append(156 if k % 50 == 0 else 60 + (k % 19))
    # span split by ONE marker: 150 + marker + 150 = merged 301 >= T_STUCK, reportable only by merging
    _feed_seq(sc, quiet + [100] * 150 + [156] + [100] * 150 + _pleth(W + 50))
    sc.close()
    rows = [r for r in _rows(sc.path) if r[7] == "stuck"]
    assert len(rows) == 1
    assert rows[0][2] == "100" and int(rows[0][4]) >= T_STUCK
    assert rows[0][8] == "flat/varied"


def test_the_rule_line_states_the_window_and_its_threshold(tmp_path):
    """A reader must be able to reproduce the class from the samples: the window and the distinct-value
    threshold ride the rule line, beside the other parameters. And no kind vocabulary survives."""
    sc = writers._RunSidecar(str(tmp_path / "x_PPG.txt"), "ppg1", T_STUCK)
    sc.close()
    head = open(sc.path, encoding="utf-8").read().splitlines()
    assert f"bracket_window={writers.BRACKET_WINDOW}" in head[0]
    assert f"bracket_varied_min={writers.BRACKET_VARIED_MIN}" in head[0]
    assert "kinds=" not in head[0] and "unit=unknown" in head[0]
    assert head[1] == writers._RunSidecar.HEADER and head[1].endswith(";rule;bracket;contact")
    assert "contact_source=none" in head[0] and "contact_tol_s=2" in head[0] and "contact_rule=majority" in head[0]
    assert not hasattr(writers, "run_kind") and not hasattr(writers, "RUN_KIND_BY_STREAM")


def test_PLANT_bracketing_changes_NOTHING_about_which_runs_are_emitted(tmp_path):
    """The run-length gate is untouched: the same feed emits the same (value, n) rows as before D5 —
    only the ninth column carries the neighbourhood. In particular a 41-sample worn plateau at 100
    (ON1's longest) is still below min_run and never becomes a row."""
    W = writers.BRACKET_WINDOW
    sc = writers._RunSidecar(str(tmp_path / "x_PPG.txt"), "ppg1", 200)
    seq = _pleth(W) + [100] * 41 + [95, 97] + [100] * 250 + [80] + [0] * 199 + [3] + [199] * 260 + _pleth(W, seed=5)
    _feed_seq(sc, seq)
    sc.close()
    rows = [(r[2], r[4], r[8]) for r in _rows(sc.path) if r[7] == "stuck"]
    assert [(v, n) for v, n, _b in rows] == [("100", "250"), ("199", "260")]
    assert all("/" in b and b.split("/")[0] in ("varied", "flat", "unavailable") for _v, _n, b in rows)


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# THE DEVICE'S OWN WORD — `contact`, the second witness (owner "fix it", 2026-09-19)
# ══════════════════════════════════════════════════════════════════════════════════════════════════

T0 = _dt.datetime(2026, 9, 19, 18, 40, 49)


def _span_times(before_len, span_len, t0=T0):
    """Host times (start, end) a flat span will occupy when fed at 8 ms/sample after `before_len` samples."""
    return (
        t0 + _dt.timedelta(milliseconds=8 * before_len),
        t0 + _dt.timedelta(milliseconds=8 * (before_len + span_len - 1)),
    )


def _span(sc, before_seq, span_len, after_seq, t0=T0):
    """Feed before + a flat-100 span + after at 8 ms/sample. NOTE the frames into the ledger BEFORE
    calling this: the span's row is written the moment its after-window completes, i.e. during the feed."""
    seq = before_seq + [100] * span_len + after_seq
    for k, v in enumerate(seq):
        sc.feed("channel 0", v, t0 + _dt.timedelta(milliseconds=8 * k))
    return _span_times(len(before_seq), span_len, t0)


def test_ledger_majority_none_vs_zero_are_DIFFERENT_facts():
    """`none` = no frame overlapped the span; `0` = the device declared lead-off. The two must never
    share a value — the same trap as unavailable/flat, one witness over."""
    L = writers.ContactLedger()
    a = T0
    b = T0 + _dt.timedelta(seconds=3)
    assert L.majority(a, b) == "none"
    L.note(T0 + _dt.timedelta(seconds=1), 0)
    assert L.majority(a, b) == "0"
    assert L.majority(a, b) != "none"


def test_ledger_carries_2_and_3_VERBATIM_never_collapsed_to_worn():
    L = writers.ContactLedger()
    for k, v in enumerate((2, 2, 3)):
        L.note(T0 + _dt.timedelta(seconds=k), v)
    assert L.majority(T0, T0 + _dt.timedelta(seconds=2)) == "2"
    L2 = writers.ContactLedger()
    L2.note(T0, 3)
    assert L2.majority(T0, T0) == "3"
    L3 = writers.ContactLedger()
    L3.note(T0, None)  # a frame with no byte declares nothing
    assert L3.majority(T0, T0) == "none"


def test_ledger_join_window_is_PLUS_MINUS_2s_and_majority_ties_go_to_the_smaller_value():
    L = writers.ContactLedger()
    L.note(T0 - _dt.timedelta(seconds=2.5), 0)  # outside: 2.5 s before the span
    L.note(T0 - _dt.timedelta(seconds=1.9), 1)  # inside
    L.note(T0 + _dt.timedelta(seconds=4.9), 0)  # inside (span ends at +3 s, +2 s tolerance)
    L.note(T0 + _dt.timedelta(seconds=5.1), 1)  # outside
    assert L.majority(T0, T0 + _dt.timedelta(seconds=3)) == "0"  # 1 vs 1 → tie → smaller value (lead-off)
    L.note(T0 + _dt.timedelta(seconds=1), 1)
    assert L.majority(T0, T0 + _dt.timedelta(seconds=3)) == "1"  # 2 vs 1


def test_a_row_carries_BOTH_witnesses_and_they_can_disagree(tmp_path):
    """The evening's occlusion shape: the waveform is flat 100 between pulsatile stretches (bracket says
    varied/varied) while the device says contact=1 the whole time. Both on the row; neither hides the
    other. And the flashlight shape: same bracket, device says 0."""
    W = writers.BRACKET_WINDOW
    L = writers.ContactLedger()
    sc = writers._RunSidecar(str(tmp_path / "occ_PPG.txt"), "ppg1", T_STUCK, contact=L)
    a, b = _span_times(W + 50, T_STUCK + 10)
    for k in range(-3, 8):
        L.note(a + _dt.timedelta(seconds=k), 1)
    _span(sc, _pleth(W + 50), T_STUCK + 10, _pleth(W + 50, seed=11))
    sc.close()
    rows = [r for r in _rows(sc.path) if r[7] == "stuck"]
    assert [(r[2], r[8], r[9]) for r in rows] == [("100", "varied/varied", "1")]

    L2 = writers.ContactLedger()
    sc2 = writers._RunSidecar(str(tmp_path / "lamp_PPG.txt"), "ppg1", T_STUCK, contact=L2)
    a, b = _span_times(W + 50, T_STUCK + 10)
    L2.note(a - _dt.timedelta(seconds=1), 1)
    for k in range(0, 4):
        L2.note(a + _dt.timedelta(seconds=k), 0)
    _span(sc2, _pleth(W + 50), T_STUCK + 10, _pleth(W + 50, seed=11))
    sc2.close()
    rows2 = [r for r in _rows(sc2.path) if r[7] == "stuck"]
    assert [(r[2], r[8], r[9]) for r in rows2] == [("100", "varied/varied", "0")]
    assert "contact_source=oxyframe" in open(sc2.path, encoding="utf-8").readline()


def test_a_span_with_NO_overlapping_frame_reads_none_even_with_a_ledger(tmp_path):
    """Frames exist for the session but none within ±2 s of this span (a frame gap): `none`, not 0."""
    W = writers.BRACKET_WINDOW
    L = writers.ContactLedger()
    sc = writers._RunSidecar(str(tmp_path / "gap_PPG.txt"), "ppg1", T_STUCK, contact=L)
    a, b = _span_times(W + 50, T_STUCK + 10)
    L.note(a - _dt.timedelta(seconds=30), 0)
    L.note(b + _dt.timedelta(seconds=30), 0)
    _span(sc, _pleth(W + 50), T_STUCK + 10, _pleth(W + 50, seed=11))
    sc.close()
    rows = [r for r in _rows(sc.path) if r[7] == "stuck"]
    assert [(r[2], r[9]) for r in rows] == [("100", "none")]


def test_streams_without_the_byte_read_none_and_say_so_on_the_rule_line(tmp_path):
    """The Verity and the ACC streams have no contact byte: no ledger by construction, every row `none`,
    `contact_source=none` on the comment line so a reader is not left to infer it. Bracketing is their
    only witness."""
    w = StreamWriter(str(tmp_path / "V_PPG.txt"), "ppg", fsync=False)
    assert w._runs is not None and w._runs._contact is None
    w._runs._fh.flush()
    assert "contact_source=none" in open(w._runs.path, encoding="utf-8").readline()
    w.close()


def test_the_ring_writer_forwards_the_ledger_to_its_sidecar(tmp_path):
    L = writers.ContactLedger()
    w = StreamWriter(str(tmp_path / "R_PPG.txt"), "ppg1", fsync=False, contact=L)
    assert w._runs is not None and w._runs._contact is L
    w._runs._fh.flush()
    assert "contact_source=oxyframe" in open(w._runs.path, encoding="utf-8").readline()
    w.close()


def test_a_row_whose_after_window_completes_BEFORE_the_warm_up_verdict_waits_in_the_buffer(tmp_path):
    """Two hold points, in the right order. A qualifying span early in a file is held for its after-
    window (D5); if that window completes while the channel's hold-class is still undecided, the row
    goes into the warm-up buffer and is released — or dropped as `held` — when the verdict lands.
    Here the verdict is `variable`, so the row is released with the bracket it earned."""
    sc = writers._RunSidecar(
        str(tmp_path / "x_PPG.txt"), "ppg1", 30
    )  # min_run 30: the span qualifies, the 25-runs do not
    seq = _pleth(20) + [100] * 30  # 20 runs of 1, then the span
    seq += [v for v in range(200, 215) for _ in range(25)]  # 15 runs of 25 → after-window done at ~run 36
    seq += _pleth(40, seed=13)  # 40 more length-1 runs → verdict at run 64
    _feed_seq(sc, seq)
    sc._fh.flush()
    body = open(sc.path, encoding="utf-8").read()
    assert "class=variable" in body  # the verdict landed
    rows = [r for r in _rows(sc.path) if r[7] == "stuck"]
    assert [(r[2], r[4], r[8]) for r in rows] == [("100", "30", "unavailable/flat")]
    # released AFTER the verdict line, not before it
    assert body.index("class=variable") < body.index(";100;20;30;")
    sc.close()


# ── THE CLASS IS PER WINDOW (residue 2026-09-06-warmup-verdict-goes-stale, 2026-09-22) ──────────────
# Plants: a stream that HOLDS for one window and then VARIES, and the reverse. Under the old
# once-per-night verdict the first keeps `held` and suppresses every sub-T_STUCK row for the rest of the
# recording; the second keeps `variable` and over-reports. Both were verified red on the old code.


def _hold_runs(sc, ch, n_runs, r0=0, t0=0, hz=10.0):
    """`n_runs` runs of the 6/7 zero-order-hold cadence; returns (next run value, next sample index)."""
    t = t0
    for r in range(n_runs):
        for _ in range(6 + (r % 2)):
            sc.feed(ch, r0 + r, _phone(t, hz=hz))
            t += 1
    return r0 + n_runs, t


def _varied_runs(sc, sc_ch, n_runs, r0, t0, hz=10.0, stuck_every=0, stuck_len=0):
    """`n_runs` runs of varied lengths 1..5 (never a hold); every `stuck_every`-th run is `stuck_len`
    long instead — a sub-T_STUCK run the sidecar should REPORT on a variable channel."""
    t = t0
    for r in range(n_runs):
        n = stuck_len if (stuck_every and r % stuck_every == 0) else 1 + (r % 5)
        for _ in range(n):
            sc.feed(sc_ch, r0 + r, _phone(t, hz=hz))
            t += 1
    return r0 + n_runs, t


def test_a_hold_that_later_varies_TRANSITIONS_and_its_later_sub_T_STUCK_rows_are_REPORTED(tmp_path):
    """The residue's case. Window 0 is a hold (rows dropped — cadence, not absence); window 1 onward is
    variable, so a 20-sample run there is a reportable span. Under the once-per-night verdict it was
    suppressed to the end of the recording."""
    sc = _RunSidecar(str(tmp_path / "H_ACC.txt"), "accraw", 10)
    ch = "X [raw]"
    r, t = _hold_runs(sc, ch, HELD_WARMUP_RUNS)  # window 0: held
    r, t = _varied_runs(sc, ch, 3 * HELD_WARMUP_RUNS, r, t, stuck_every=16, stuck_len=20)  # windows 1-3: variable
    sc.close()
    body = open(sc.path).read()
    assert sc.klass[ch] == "variable" and sc.transitions[ch] == 1
    lines = [ln for ln in body.splitlines() if ln.startswith(f"# stream=accraw channel={ch} class=")]
    assert [ln.split("class=")[1].split()[0] for ln in lines] == ["held", "variable"], lines
    assert "window=0 confirmed=1 at=" in lines[0]
    # HYSTERESIS: window 1 measured variable but the class in force stayed held (confirm 2); the
    # transition lands on window 2, confirmed=2, and is stamped with that window's instant.
    assert f"window={HELD_CONFIRM_WINDOWS} confirmed={HELD_CONFIRM_WINDOWS} at=" in lines[1]
    assert "class=variable windows=4 transitions=1 partial=0" in body
    rows = _rows(sc.path)
    assert rows and all(r_[4] == "20" for r_ in rows), rows
    assert len(rows) == 8, (
        "the 20-sample runs of the windows judged variable (2 of the 3: the first paid the confirm lag)"
    )


def test_a_variable_stream_that_becomes_a_hold_TRANSITIONS_and_stops_over_reporting(tmp_path):
    """The reverse: window 0 variable (its 20-sample runs reported), windows 1+ a hold — whose 6/7
    cadence must not be reported as spans. Under the once-per-night verdict the hold's rows kept
    coming (min_run=6 makes every held run a 'span')."""
    sc = _RunSidecar(str(tmp_path / "V_ACC.txt"), "accraw", 6)
    ch = "X [raw]"
    r, t = _varied_runs(sc, ch, HELD_WARMUP_RUNS, 0, 0, stuck_every=16, stuck_len=20)  # window 0: variable
    r, t = _hold_runs(sc, ch, 3 * HELD_WARMUP_RUNS, r, t)  # windows 1-3: held
    sc.close()
    body = open(sc.path).read()
    assert sc.klass[ch] == "held" and sc.transitions[ch] == 1
    assert "class=held windows=4 transitions=1 partial=0" in body
    rows = _rows(sc.path)
    spans = [r_ for r_ in rows if r_[4] == "20"]
    cadence = [r_ for r_ in rows if r_[4] in ("6", "7")]
    assert len(spans) == 4, "window 0's spans"
    # THE COST OF THE CONFIRM LAG, stated: window 1's cadence rows were judged by the class in force
    # (variable) and written; from window 2 the hold is in force and the cadence is silent again.
    assert len(cadence) == HELD_WARMUP_RUNS, "exactly one window of cadence over-reported, never more"


def test_a_stable_hold_writes_ONE_class_line_and_zero_transitions_across_many_windows(tmp_path):
    """The ring's real ACC: a 6/7 hold all night. Re-deciding per window must not produce a line per
    window — only a change of class is a transition."""
    sc = _RunSidecar(str(tmp_path / "S_ACC.txt"), "accraw", T_STUCK)
    ch = "X [raw]"
    _hold_runs(sc, ch, 5 * HELD_WARMUP_RUNS + 3)  # five windows and a partial tail
    sc.close()
    body = open(sc.path).read()
    assert body.count(f"# stream=accraw channel={ch} class=") == 1
    assert "windows=5 transitions=0 partial=1" in body and sc.transitions.get(ch, 0) == 0
    assert _rows(sc.path) == []


def test_a_trailing_partial_window_keeps_the_class_in_force_and_says_so(tmp_path):
    """Fewer than HELD_WARMUP_RUNS runs after the last decision: too little to re-decide, so the class
    in force judges those rows — variable here, so the tail's 20-sample run IS written."""
    sc = _RunSidecar(str(tmp_path / "P_PPG.txt"), "ppg1", 10)
    ch = "channel 0"
    r, t = _varied_runs(sc, ch, HELD_WARMUP_RUNS, 0, 0)  # window 0: variable
    _varied_runs(sc, ch, 5, r, t, stuck_every=1, stuck_len=20)  # a partial tail with spans
    sc.close()
    body = open(sc.path).read()
    assert "class=variable windows=1 transitions=0 partial=1" in body
    assert len(_rows(sc.path)) == 5


def test_a_stuck_run_is_written_unconditionally_in_a_held_window_still(tmp_path):
    """Per-window classing changes nothing about T_STUCK: a run at or over it is written in every
    window, held or not — the row least safe to suppress."""
    sc = _RunSidecar(str(tmp_path / "T_ACC.txt"), "accraw", T_STUCK)
    ch = "X [raw]"
    r, t = _hold_runs(sc, ch, HELD_WARMUP_RUNS + 10)
    for _ in range(T_STUCK + 5):
        sc.feed(ch, 999, _phone(t, hz=10.0))
        t += 1
    _hold_runs(sc, ch, 10, r + 1, t)
    sc.close()
    rows = _rows(sc.path)
    assert len(rows) == 1 and rows[0][2] == "999" and int(rows[0][4]) >= T_STUCK
    assert sc.klass[ch] == "held"


def test_an_external_emitter_that_names_no_window_is_judged_by_the_class_in_force(tmp_path):
    """`emit_run` is the seam a back-check writes through; it names no window, so the class currently
    in force decides — held drops it, variable writes it, undecided buffers it until close."""
    sc = _RunSidecar(str(tmp_path / "E_ACC.txt"), "accraw", 10)
    ch = "X [raw]"
    sc.emit_run(ch, 1, 0, 12, 100.0, 1, "rail-run")  # undecided: buffered
    _hold_runs(sc, ch, HELD_WARMUP_RUNS)  # held now
    sc.emit_run(ch, 2, 0, 12, 100.0, 1, "rail-run")  # held: dropped
    sc.close()
    assert _rows(sc.path) == [], (
        "the undecided row waited for a verdict; the verdict was held, so it was dropped with the rest"
    )
    sc2 = _RunSidecar(str(tmp_path / "E2_PPG.txt"), "ppg1", 10)
    _varied_runs(sc2, "channel 0", HELD_WARMUP_RUNS, 0, 0)  # variable now
    sc2.emit_run("channel 0", 3, 0, 12, 100.0, 1, "rail-run")
    sc2.close()
    assert [r_[7] for r_ in _rows(sc2.path)] == ["rail-run"]


def test_the_exit_band_a_held_window_whose_share_dips_under_the_entry_threshold_stays_held(tmp_path):
    """The measured jitter of a real hold: windows at share 0.80–0.85 (p1–p5 on the ring's ACC) must not
    flip the class. One window of the 6/7 cadence with 12 of 64 runs of other lengths scores ≈ 0.81 —
    below entry (0.85), above exit (0.70): no transition. Then two windows at share ≈ 0.5 DO leave."""
    sc = _RunSidecar(str(tmp_path / "B_ACC.txt"), "accraw", T_STUCK)
    ch = "X [raw]"
    r, t = _hold_runs(sc, ch, HELD_WARMUP_RUNS)  # window 0: held, share 1.0
    for i in range(HELD_WARMUP_RUNS):  # window 1: 52 cadence runs + 12 of length 3
        n = 3 if i % 5 == 0 else 6 + (i % 2)
        for _ in range(n):
            sc.feed(ch, r, _phone(t, hz=10.0))
            t += 1
        r += 1
    for i in range(2 * HELD_WARMUP_RUNS):  # windows 2-3: half the runs are odd lengths
        n = 3 if i % 2 == 0 else 6
        for _ in range(n):
            sc.feed(ch, r, _phone(t, hz=10.0))
            t += 1
        r += 1
    sc.close()
    body = open(sc.path).read()
    lines = [ln for ln in body.splitlines() if ln.startswith(f"# stream=accraw channel={ch} class=")]
    assert len(lines) == 2 and "window=3 confirmed=2" in lines[1], lines
    assert sc.transitions[ch] == 1 and "windows=4 transitions=1" in body
    w1 = [ln for ln in lines if "window=1 " in ln]
    assert w1 == [], "the dip under 0.85 but over 0.70 wrote no transition"


def _window_with_share(sc, ch, r, t, share, hz=10.0):
    """One 64-run window of the 6/7 cadence in which `share` of the runs are cadence and the rest are
    length 3 — a run-length histogram with a KNOWN top-2 share, independent of any corpus."""
    n_odd = round(HELD_WARMUP_RUNS * (1 - share))
    for i in range(HELD_WARMUP_RUNS):
        n = 3 if i < n_odd else 6 + (i % 2)
        for _ in range(n):
            sc.feed(ch, r, _phone(t, hz=hz))
            t += 1
        r += 1
    return r, t


def test_a_pleth_that_dithers_at_the_band_s_edge_never_flips(tmp_path):
    """The plant the band was NOT fitted on: 200 windows alternating share 0.83 / 0.87 — just under and
    just over the 0.85 entry, inside p1–p5 of the real hold's jitter. Once held, none of the 0.83 windows
    (above the 0.70 exit) may flip it: ONE class line, ZERO transitions, the cadence silent."""
    sc = _RunSidecar(str(tmp_path / "D_ACC.txt"), "accraw", T_STUCK)
    ch = "X [raw]"
    r, t = _window_with_share(sc, ch, 0, 0, 0.90)  # enter: held
    for i in range(200):
        r, t = _window_with_share(sc, ch, r, t, 0.83 if i % 2 == 0 else 0.87)
    sc.close()
    body = open(sc.path).read()
    assert body.count(f"# stream=accraw channel={ch} class=") == 1 and "class=held windows=201 transitions=0" in body
    assert _rows(sc.path) == []


def test_a_variable_stream_dithering_just_under_entry_never_enters_held(tmp_path):
    """The mirror: share 0.80 / 0.84 for 100 windows never reaches 0.85, so the class stays variable and
    every window's rows are written — hysteresis must not manufacture a hold either."""
    sc = _RunSidecar(str(tmp_path / "U_ACC.txt"), "accraw", T_STUCK)
    ch = "X [raw]"
    r, t = 0, 0
    for i in range(100):
        r, t = _window_with_share(sc, ch, r, t, 0.80 if i % 2 == 0 else 0.84)
    sc.close()
    body = open(sc.path).read()
    assert sc.klass[ch] == "variable" and "class=variable windows=100 transitions=0" in body
    assert body.count(f"# stream=accraw channel={ch} class=") == 1


def test_a_transition_at_a_KNOWN_instant_is_stamped_at_that_instant_plus_the_confirm_lag_never_earlier(tmp_path):
    """The hold ends at sample index 64×6.5 (the first varied run); the transition may only be declared
    once HELD_CONFIRM_WINDOWS variable windows have closed after it — its `at=` stamp is the host time
    of the run that closed that window, later than the change and within the stated lag."""
    sc = _RunSidecar(str(tmp_path / "K_ACC.txt"), "accraw", 10)
    ch = "X [raw]"
    r, t_change = _hold_runs(sc, ch, HELD_WARMUP_RUNS)
    r, t_end = _varied_runs(sc, ch, 3 * HELD_WARMUP_RUNS, r, t_change)
    sc.close()
    body = open(sc.path).read()
    line = [ln for ln in body.splitlines() if f"channel={ch} class=variable" in ln][0]
    at = line.rsplit(" at=", 1)[1].strip()
    change_ts = _phone(t_change, hz=10.0).isoformat(timespec="milliseconds")
    # the varied windows average 3 samples/run: window k closes at ≈ t_change + k·64·3 samples
    lag_hi = _phone(t_change + (HELD_CONFIRM_WINDOWS + 1) * HELD_WARMUP_RUNS * 3, hz=10.0).isoformat(
        timespec="milliseconds"
    )
    assert change_ts < at <= lag_hi, (change_ts, at, lag_hi)
    assert f"confirmed={HELD_CONFIRM_WINDOWS}" in line


# ── RESUME IS THE RUN SIDECAR'S OWN PROPERTY, NOT THE PARENT'S (2026-09-23) ─────────────────────
# `_RunSidecar` INHERITED `resumed` from its parent StreamWriter and was the last writer here doing
# so after #2928 fixed the seam sidecar. The parent's stream file and this sidecar are TWO DIFFERENT
# FILES, and inheritance cannot see the case the self-detect idiom exists for: the stream file
# non-empty while the sidecar is absent or 0 bytes — which is what a crash before the 64 KB buffer
# flushed leaves behind. The inherited True then opens "a" and skips the header, so the sidecar never
# states its own rule.
def _runs_path(p):
    return p[:-4] + "RUNS.txt"


def test_a_resumed_PARENT_with_a_MISSING_run_sidecar_still_writes_the_header(tmp_path):
    import writers

    p = str(tmp_path / "Wellue_O2Ring-S_x_20260923010000_PPG.txt")
    w1 = writers.StreamWriter(p, "ppg1", fsync=False)
    w1.write_ppg(_dt.datetime(2026, 9, 23, 1, 0, 0), 1_000_000_000, 0.0, (100,), 5)
    w1.close()
    assert os.path.exists(_runs_path(p)), "the run sidecar opens eagerly — setup assumption"
    os.remove(_runs_path(p))  # the divergence: parent resumable, sidecar gone

    w2 = writers.StreamWriter(p, "ppg1", fsync=False)
    assert w2.resumed, "the PARENT is resuming — that is the setup"
    w2.write_ppg(_dt.datetime(2026, 9, 23, 1, 0, 1), 1_008_000_000, 0.0, (101,), 5)
    w2.close()
    body = open(_runs_path(p)).read()
    assert body.startswith("# stream=ppg1 rule=stuck"), f"a sidecar that never states its rule: {body!r}"


def test_an_EMPTY_run_sidecar_is_NOT_a_resume_and_gets_its_header(tmp_path):
    """A crash before the 64 KB buffer flushed leaves the file there and 0 bytes. `os.path.exists`
    alone calls that a resume; only the SIZE separates "a file is there" from "it has something"."""
    import writers

    p = str(tmp_path / "Wellue_O2Ring-S_x_20260923010000_PPG.txt")
    w1 = writers.StreamWriter(p, "ppg1", fsync=False)
    w1.write_ppg(_dt.datetime(2026, 9, 23, 1, 0, 0), 1_000_000_000, 0.0, (100,), 5)
    w1.close()
    # The crash shape: the STREAM file kept its rows, this sidecar's buffer never reached disk.
    # Truncating is what makes the two files DISAGREE — without it the parent is not resuming and
    # the divergent branch is never reached (this test passed on main until it set that up).
    open(_runs_path(p), "w").close()
    assert os.path.getsize(p) > 0 and os.path.getsize(_runs_path(p)) == 0

    w2 = writers.StreamWriter(p, "ppg1", fsync=False)
    assert w2.resumed, "the PARENT is resuming from its own non-empty file"
    w2.write_ppg(_dt.datetime(2026, 9, 23, 1, 0, 1), 1_008_000_000, 0.0, (101,), 5)
    w2.close()
    body = open(_runs_path(p)).read()
    assert body.startswith("# stream=ppg1 rule=stuck"), f"an empty file is not a resume: {body!r}"


def test_a_run_sidecar_resuming_its_OWN_non_empty_file_does_not_re_emit_the_header(tmp_path):
    import writers

    p = str(tmp_path / "Wellue_O2Ring-S_x_20260923010000_PPG.txt")
    w1 = writers.StreamWriter(p, "ppg1", fsync=False)
    w1.write_ppg(_dt.datetime(2026, 9, 23, 1, 0, 0), 1_000_000_000, 0.0, (100,), 5)
    w1.close()
    first = open(_runs_path(p)).read()
    assert first.count("rule=stuck") == 1

    w2 = writers.StreamWriter(p, "ppg1", fsync=False)
    w2.write_ppg(_dt.datetime(2026, 9, 23, 1, 0, 1), 1_008_000_000, 0.0, (101,), 5)
    w2.close()
    body = open(_runs_path(p)).read()
    assert body.count("rule=stuck") == 1, "the header must not be re-emitted on a real resume"
    assert body.startswith(first), "the earlier session's bytes must survive verbatim"


# ── the H10's ECG (2026-09-24) ─────────────────────────────────────────────────────────────────────
# Until `RUN_MIN_BY_STREAM` carried `ecg`, the H10's ECG had NO run sidecar, so its validity band could
# only ever read UNKNOWN — which is what put this unit ahead of the rest of the lane. The threshold is
# derived from the stream's own distribution over the whole corpus (304 files, 196,172,536 samples); the
# table and its false-negative statement are in `writers.ECG_RUN_MIN`'s comment.


def _push_ecg(w, uv, n, start=0, hz=130.0):
    for k in range(n):
        w.write_ecg(_phone(start + k, hz), 1_000_000 * (start + k), 0.0, uv)
    return start + n


def test_the_ecg_stream_has_a_run_rule_at_all():
    """The absence this unit closes. A stream absent from `RUN_MIN_BY_STREAM` gets no sidecar, and a
    band with no sidecar to read is UNKNOWN by construction rather than by measurement."""
    assert RUN_MIN_BY_STREAM["ecg"] == writers.ECG_RUN_MIN == 30


def test_an_ecg_run_at_the_rail_is_reported_and_ordinary_quantization_is_not(tmp_path):
    """THE TWO POPULATIONS, at the lengths the corpus measured them at. A 29-sample run is inside the
    band where 97 % of runs are already high-amplitude but the natural population is not yet empty; a
    30-sample run is the shortest length at which the corpus contains NO near-baseline run at all.

    The held value here is 19164 µV — the positive rail of the real file that carries the corpus's
    longest run (1665 samples, 12.8 s, 2026-08-05) — but the RULE never looks at it. Keying on the value
    is exactly what §∅ forbids for this stream: an ECG in µV crosses zero on every beat."""
    p = tmp_path / "H_ECG.txt"
    w = StreamWriter(str(p), "ecg", fsync=False)
    i = _push_ecg(w, 18, 29)  # ordinary near-baseline quantization — MUST NOT be reported
    i = _push_ecg(w, 19164, 30, start=i)  # the shortest length the corpus says is never natural
    i = _push_ecg(w, -40, 4, start=i)  # a short tail so the long run closes normally
    w.close()

    rows = _rows(_sidecar(p))
    assert len(rows) == 1, f"exactly the 30-run, not the 29-run: {rows}"
    assert rows[0][1] == "ecg [uV]", "the channel label is the data file's own value column"
    assert (rows[0][2], rows[0][4]) == ("19164", "30")


def test_a_run_of_zero_is_reported_like_any_other_value(tmp_path):
    """§∅'s point about this stream: a µV signal crosses zero every beat, so 0 is a legal sample and a
    `!= 0` rule would be inverted here. The rule keys on LENGTH, so a held 0 is caught for the same
    reason a held rail is — and neither is caught because of what it holds."""
    p = tmp_path / "H_ECG.txt"
    w = StreamWriter(str(p), "ecg", fsync=False)
    i = _push_ecg(w, 0, 40)
    _push_ecg(w, -7, 4, start=i)
    w.close()

    rows = _rows(_sidecar(p))
    assert len(rows) == 1 and (rows[0][2], rows[0][4]) == ("0", "40")


def test_the_ecg_sidecar_records_what_it_EXAMINED_not_only_what_it_found(tmp_path):
    """THE PLANT for the defect this repo has already shipped once: a stream with a `RUN_MIN_BY_STREAM`
    key whose writer never calls `feed` produces `runs=0 examined=0`, which reads exactly like "looked
    and found nothing". Adding the key without the feed is the whole failure, so the test asserts the
    denominator and not just the finding."""
    p = tmp_path / "H_ECG.txt"
    w = StreamWriter(str(p), "ecg", fsync=False)
    _push_ecg(w, 5, 12)  # nothing long enough to report
    w.close()

    text = open(_sidecar(p)).read()
    assert "runs=0" in text and "examined=12" in text, text
    assert "min_run=30" in text, "the header publishes the threshold it used"


# ── the counter-gap rule: a raw-frame stream judged by its packet counter ─────────────────────────────
def _muse(tmp_path, counters, step_ms=10):
    p = tmp_path / "Muse_S-Athena_TEST0001_20261115010000_MUSE.txt"
    w = StreamWriter(str(p), "muse", device_axis=writers.DEVICE_AXIS_CLOCK)
    for i, c in enumerate(counters):
        w.write_muse(_phone(i * step_ms, 1000.0), 1000 + i * 100, c, bytes([9, c or 0]) + bytes(7))
    w.close()
    return p, _sidecar(p)


def test_a_muse_frame_is_written_verbatim_with_its_counter_and_clock(tmp_path):
    p, _ = _muse(tmp_path, [1, None])
    lines = open(p).read().splitlines()
    assert lines[0] == "Phone timestamp;sensor timestamp [ns];counter;bytes;hex"
    assert lines[1].split(";")[1:] == ["1000", "1", "9", "090100000000000000"]
    assert lines[2].split(";")[1:] == ["1100", "", "9", "090000000000000000"]


def test_a_counter_gap_writes_one_row_with_the_absent_frame_count(tmp_path):
    _, sc = _muse(tmp_path, [1, 2, 3, 7, 8])
    assert [r[1:] for r in _rows(sc)] == [
        ["muse", "3", "7", "3", "10.0", "1", "counter-gap", "unavailable/unavailable", "none"]
    ]
    text = open(sc).read()
    assert text.startswith("# stream=muse rule=counter-gap modulus=256 ")
    assert text.rstrip().endswith("# final rule=counter-gap examined=4 rows=1 unexamined=1 errors=0")


def test_the_counter_wraps_at_256_without_a_gap_and_a_gap_across_the_wrap_counts(tmp_path):
    _, sc = _muse(tmp_path, [254, 255, 0, 3])
    rows = _rows(sc)
    assert [(r[2], r[3], r[4]) for r in rows] == [("0", "3", "2")]


def test_a_repeated_counter_is_a_repeat_not_255_frames_lost(tmp_path):
    _, sc = _muse(tmp_path, [5, 5, 6])
    assert [(r[2], r[3], r[4], r[7]) for r in _rows(sc)] == [("5", "5", "0", "counter-repeat")]


def test_a_frame_with_no_counter_breaks_the_chain_and_is_never_read_across(tmp_path):
    """3 -> None -> 9 is not "5 frames lost": no step crosses a frame whose header did not hold."""
    _, sc = _muse(tmp_path, [3, None, 9, 10])
    assert _rows(sc) == []
    assert "examined=1 rows=0 unexamined=3" in open(sc).read()


def test_a_resumed_counter_gap_file_writes_no_second_header_and_its_first_frame_is_unexamined(tmp_path):
    p, sc = _muse(tmp_path, [1, 2])
    w = StreamWriter(str(p), "muse", device_axis=writers.DEVICE_AXIS_CLOCK)
    w.write_muse(_phone(500, 1000.0), 9000, 9, bytes(9))
    w.close()
    text = open(sc).read()
    assert text.count("Phone timestamp;stream;") == 1
    assert text.count("rule=counter-gap modulus=") == 1
    assert _rows(sc) == []  # 2 -> 9 across the resume is not judged
    assert text.rstrip().endswith("examined=0 rows=0 unexamined=1 errors=0")


def test_a_counter_gap_write_that_raises_is_counted_and_never_ends_the_recording(tmp_path):
    sc = writers._CounterGapSidecar(str(tmp_path / "x_MUSE.txt"), "muse")
    real = sc._fh

    class _Boom:
        def write(self, _):
            raise OSError("disk")

        def close(self):
            raise OSError("disk")

    sc._fh = _Boom()
    sc.count_step(T0, 1, 5, 1.0)
    sc.count_step(T0, 5, 9, 1.0)
    assert (sc.errors, sc.runs, sc.steps) == (2, 0, 2)  # each failed write counts once
    sc.close()
    assert sc.errors == 3 and sc._fh is None
    sc.count_step(T0, 9, 12, 1.0)  # a closed sidecar takes no more steps
    assert sc.steps == 2
    real.close()


def test_a_counter_gap_row_carries_the_host_step_in_ms_and_each_row_counts(tmp_path):
    """One second between two frames reads 1000.0 ms: a scale off by one part in a thousand shows."""
    _, sc = _muse(tmp_path, [1, 3, 9], step_ms=1000)
    assert [(r[2], r[3], r[5]) for r in _rows(sc)] == [("1", "3", "1000.0"), ("3", "9", "1000.0")]
    assert "examined=2 rows=2 unexamined=1 errors=0" in open(sc).read()


def test_a_counter_gap_step_with_no_host_step_writes_a_blank_duration(tmp_path):
    sc = writers._CounterGapSidecar(str(tmp_path / "y_MUSE.txt"), "muse")
    sc.count_step(T0, 1, 5, None)
    sc.close()
    assert [r[5] for r in _rows(str(tmp_path / "y_MUSERUNS.txt"))] == [""]
    assert (sc.runs, sc.errors) == (1, 0)


def test_the_counter_gap_file_is_named_from_the_last_dot_and_a_name_with_no_dot_gets_a_suffix(tmp_path, monkeypatch):
    """`a.b/f_MUSE.txt` keeps its directory, and a name with no dot takes `RUNS` at its end."""
    monkeypatch.chdir(tmp_path)
    (tmp_path / "a.b").mkdir()
    assert writers._CounterGapSidecar("a.b/f_MUSE.txt", "muse").path == "a.b/f_MUSERUNS.txt"
    sc = writers._CounterGapSidecar("f", "muse")
    assert sc.path == "fRUNS"
    sc.close()
    assert open("fRUNS").read().startswith("# stream=muse rule=counter-gap ")


def test_a_counter_gap_file_that_cannot_open_counts_one_error_and_takes_no_step(tmp_path):
    sc = writers._CounterGapSidecar(str(tmp_path / "absent-dir" / "z_MUSE.txt"), "muse")
    assert (sc._fh, sc.errors) == (None, 1)
    sc.count_step(T0, 1, 5, 1.0)
    sc.close()
    assert (sc.steps, sc.runs, sc.errors) == (0, 0, 1)


def test_a_counter_gap_file_of_one_byte_is_resumed_and_gets_no_header(tmp_path):
    """The file's own size decides resume: one byte already there means append, never truncate."""
    (tmp_path / "r_MUSERUNS.txt").write_text("x")
    sc = writers._CounterGapSidecar(str(tmp_path / "r_MUSE.txt"), "muse")
    sc.close()
    text = (tmp_path / "r_MUSERUNS.txt").read_text()
    assert text.startswith("x# final rule=counter-gap ") and "# stream=" not in text


def test_an_EMPTY_counter_gap_file_is_NOT_a_resume_and_gets_its_header(tmp_path):
    """A file of zero bytes holds no header, so the sidecar writes one (mutate-diff on #5049)."""
    f = tmp_path / "f_MUSE.txt"
    (tmp_path / "f_MUSERUNS.txt").write_text("")
    sc = writers._CounterGapSidecar(str(f), "muse")
    sc.close()
    body = (tmp_path / "f_MUSERUNS.txt").read_text()
    assert body.startswith("# stream=muse rule=counter-gap ")
    assert body.count(writers._RunSidecar.HEADER) == 1


# ── a row the disk refused is annotated by NOTHING (ABS-2 · ABS-4) ───────────────────────────────────
class _RefusingFH:
    """A handle that refuses every row, the way a full disk does. `_health.put` catches the `OSError`,
    counts the row as lost and returns False — which is the fact every sidecar below must read."""

    def __init__(self):
        self.text = ""

    def write(self, _text):
        raise OSError("no space left on device")

    def flush(self):
        pass

    def close(self):
        pass


def test_a_row_the_disk_REFUSED_reaches_no_run_sidecar_so_examined_matches_the_file(tmp_path):
    """`_row` discarded the result of `_health.put`, so every writer fed the run sidecar a sample the
    file had just refused. The sidecar then described spans of a stream that is in NO file: `examined`
    counted samples a reader cannot find, and a long enough refused span would have published a `stuck`
    run over rows that do not exist. `examined` is the sidecar's own claim about what it read, so it is
    held against the file's row count here, not against the number of calls."""
    p = tmp_path / "REF_PPG.txt"
    w = StreamWriter(str(p), "ppg1", fsync=False)
    _push(w, 500, 10)  # ten rows that land
    real, w._fh = w._fh, _RefusingFH()  # from here the disk refuses, and `rows_lost` counts
    _push(w, 500, T_STUCK + 20, start=10)  # a span long enough to qualify — none of it written
    w._fh = real
    w.close()

    body = open(_sidecar(p)).read()
    data_rows = len(open(p).read().splitlines()) - 1  # minus the header
    assert (w.rows, w.rows_lost, data_rows) == (10, T_STUCK + 20, 10)
    assert "examined=10 channels=1" in body, body
    assert _rows(_sidecar(p)) == [], "a stuck run was published over rows that are in no file"


def test_a_pletha_row_the_disk_REFUSED_reaches_no_run_sidecar(tmp_path):
    """`write_pletha` discarded the result of `_row` after every other optical writer read it, so the
    ring's raw waveform still fed the run sidecar over rows the disk had refused (Tern triage of
    Shrike report 1903 A1). Held against the file's row count, as above, not against the calls."""
    p = tmp_path / "REF_PLETHA.txt"
    w = StreamWriter(str(p), "pletha", fsync=False)
    for i in range(10):  # ten rows that land
        w.write_pletha(_phone(i), None, 4000 + (i % 5), 0)
    real, w._fh = w._fh, _RefusingFH()
    for i in range(10, 10 + T_STUCK + 20):  # a held span long enough to qualify, none of it written
        w.write_pletha(_phone(i), None, 4096, 0)
    w._fh = real
    w.close()

    body = open(_sidecar(p)).read()
    data_rows = len(open(p).read().splitlines()) - 1  # minus the header
    assert (w.rows, w.rows_lost, data_rows) == (10, T_STUCK + 20, 10)
    assert "examined=10 channels=1" in body, body
    assert _rows(_sidecar(p)) == [], "a stuck run was published over rows that are in no file"


def test_a_muse_frame_the_disk_REFUSED_is_a_gap_in_the_file_not_a_clean_counter_step(tmp_path):
    """The counter chain steps on the FILE. A frame that never landed is absent from it, so the chain
    does not advance over that frame: the next frame that lands steps from the last one a reader can
    find, and its sidecar row reports the hole the file really has. Stepping over the lost frame
    instead wrote `absent=0` across a file that was short one frame."""
    p = tmp_path / "Muse_S-Athena_TEST0001_20261115010000_MUSE.txt"
    w = StreamWriter(str(p), "muse", device_axis=writers.DEVICE_AXIS_CLOCK)
    w.write_muse(_phone(0, 1000.0), 1000, 1, bytes(9))
    real, w._fh = w._fh, _RefusingFH()
    w.write_muse(_phone(10, 1000.0), 1100, 2, bytes(9))  # refused: it is in no file
    w._fh = real
    w.write_muse(_phone(20, 1000.0), 1200, 3, bytes(9))
    w.close()

    assert [ln.split(";")[2] for ln in open(p).read().splitlines()[1:]] == ["1", "3"]
    sc = _sidecar(p)
    assert [(r[2], r[3], r[4]) for r in _rows(sc)] == [("1", "3", "1")], open(sc).read()
    assert "examined=1 rows=1 unexamined=1" in open(sc).read()


def test_a_failed_channel_final_no_longer_takes_the_trailer_that_says_the_file_LOOKED(tmp_path):
    """The trailer is the only place `errors` is ever published — the counter lives in memory and the
    process exits. It used to ride the same `try` as the per-channel final lines, so ONE failed channel
    line took it with it and the file read exactly like a sidecar that never ran. Its own attempt also
    reports that failure, because `errors` is counted before the trailer formats it."""
    sc = _RunSidecar(str(tmp_path / "TRL_PPG.txt"), "ppg1", T_STUCK)
    sc.feed("channel 0", 1, _phone(0))
    sc.feed("channel 0", 2, _phone(1))

    class _BoomOnTheChannelFinal:
        def __init__(self):
            self.lines = []

        def write(self, text):
            if text.startswith("# final channel="):
                raise OSError("the disk filled on the census line")
            self.lines.append(text)

        def close(self):
            pass

    sc._fh = fh = _BoomOnTheChannelFinal()
    sc.close()
    trailer = [ln for ln in fh.lines if ln.startswith("# runs=")]
    assert len(trailer) == 1, fh.lines
    assert "errors=1" in trailer[0] and "examined=2 channels=1" in trailer[0], trailer
    assert sc.errors == 1


# ── `first_index` is a row of the FILE, across a resume (ABS-3 part 1) ───────────────────────────────
def test_a_RESUMED_run_sidecar_indexes_the_FILE_not_its_own_session(tmp_path):
    """`first_index` names the position of a span's first sample in the stream file. The per-channel
    counter starts at 0 every session, so on a resumed file every index was short by the rows the
    earlier session wrote: the column pointed into a file nobody has, and the rows above it in the
    SAME sidecar pointed into the real one. `examined` is the other half, and it must not move: it is
    this session's census of what it read, not a claim about the file."""
    p = tmp_path / "RS_PPG.txt"
    w = StreamWriter(str(p), "ppg1", fsync=False)
    _push(w, 7, 5)  # five samples, no span: 5 is far below `min_run`
    w.close()
    assert len(open(p).read().splitlines()) - 1 == 5

    after = writers.BRACKET_WINDOW
    w2 = StreamWriter(str(p), "ppg1", fsync=False)  # the reopen: both files append
    i = _push(w2, 1, 3, start=5)
    i = _push(w2, 500, T_STUCK, start=i)
    for k in range(after):  # a VARIED tail: it completes the bracket window and is no span itself
        w2.write_ppg(_phone(i + k), 0, 0.0, (9 + k % 2,), 0)
    w2.close()

    (row,) = [r for r in _rows(_sidecar(p)) if r[7] == "stuck"]
    assert row[3] == str(5 + 3), "the span starts at row 8 of the file, after five resumed rows"
    data = [ln.split(";") for ln in open(p).read().splitlines()[1:]]
    assert data[8][2] == "500", "and row 8 of the file is the one the index names"
    final = [ln for ln in open(_sidecar(p)).read().splitlines() if ln.startswith("# runs=")][-1]
    assert f"examined={3 + T_STUCK + after}" in final, final


def test_a_stream_file_the_sidecar_CANNOT_read_gives_an_absent_index_never_a_zero(tmp_path):
    """§∅ at the base. A 0 would say "the top of the file", which is exactly what a reader could not
    tell from "nobody knew". The sidecar still opens, still detects, and still says it looked."""
    d = tmp_path / "UNR_PPG.txt"
    d.mkdir()  # a directory where the stream file belongs: it exists and it cannot be read
    sc = _RunSidecar(str(d), "ppg1", T_STUCK)
    assert sc._base is None
    after = writers.BRACKET_WINDOW
    _feed_seq(sc, [1] * (T_STUCK + 2) + [9 + k % 2 for k in range(after)])
    sc.close()
    (row,) = [r for r in _rows(sc.path) if r[7] == "stuck"]
    assert row[3] == "", row
    assert f"examined={T_STUCK + 2 + after}" in open(sc.path).read()


def test_the_existing_row_count_reads_past_one_block(tmp_path):
    """A night's stream file is megabytes, so the count reads BLOCKS and never one Python object per
    row. The first block is 64 KB; this file is larger, which is the case the loop exists for."""
    p = tmp_path / "BIG_PPG.txt"
    with open(p, "w", newline="\n") as fh:
        fh.write("# stream=ppg1 rule=stuck min_run=30\n")
        fh.write(_RunSidecar.HEADER + "\n")
        # The bytes of a row do not matter to a newline count, and a real stamp here would put this
        # whole test file in the fixture-provenance population for no assertion's sake.
        for i in range(4000):
            fh.write(f"row {i}{' ' * 20}\n")
    assert os.path.getsize(str(p)) > (1 << 16), "the file must exceed one block or the loop is unread"
    assert writers._existing_rows(str(p)) == 4000


def test_a_file_past_the_scan_bound_publishes_an_ABSENT_base_never_a_truncated_count(tmp_path, monkeypatch):
    """∅ The block scan is BOUNDED, so that no mutant of it can run without end and leave the mutation
    gate with a verdict about nothing. A bound can be reached, and then the row count is unknown: the
    number the loop stopped at names a position the next row does not take. So the answer is None.

    The three bounds shrink here instead of the file growing to 16 GiB."""
    p = tmp_path / "LONG_PPG.txt"
    p.write_text("# stream=ppg1\n" + _RunSidecar.HEADER + "\n" + "".join(f"row {i}\n" for i in range(50)))
    monkeypatch.setattr(writers, "_SCAN_HEAD", 8)
    monkeypatch.setattr(writers, "_SCAN_BLOCK", 8)
    monkeypatch.setattr(writers, "_SCAN_MAX_BLOCKS", 2)
    assert writers._existing_rows(str(p)) is None
    # The same file under the real bounds answers with its count, so the None above is the bound
    # speaking and never the file. The head bound returns too: a truncated head hides the comment and
    # the header from the prefix regex, and then the count would include the two of them.
    monkeypatch.setattr(writers, "_SCAN_HEAD", 1 << 16)
    monkeypatch.setattr(writers, "_SCAN_MAX_BLOCKS", 1 << 14)
    assert writers._existing_rows(str(p)) == 50


def test_the_existing_row_count_tells_an_absent_file_from_an_unreadable_one(tmp_path):
    """An absent file holds no rows, and 0 is the true count. A file that cannot be read is UNKNOWN,
    and the two must never share an answer."""
    assert writers._existing_rows(str(tmp_path / "never-written.txt")) == 0
    hdr = tmp_path / "h_PPG.txt"
    hdr.write_text("# stream=ppg1 rule=stuck\n" + _RunSidecar.HEADER + "\n")
    assert writers._existing_rows(str(hdr)) == 0, "a header is not a row"
    torn = tmp_path / "t_PPG.txt"
    torn.write_text("# stream=ppg1\nPhone timestamp;a;b")  # no newline after the header
    assert writers._existing_rows(str(torn)) == 0
    d = tmp_path / "d_PPG.txt"
    d.mkdir()
    assert writers._existing_rows(str(d)) is None


# ── THE SIDECAR'S OWN FILE: its name, its resume, its header (#6588 survivors) ─────────────────────
#
# Everything below observes a value a reader of the file can see. The mutation gate reports the whole
# FUNCTION a diff touched, so these cover lines the #6588 diff did not move: the file naming, the
# resume question, the before-window placement, the teardown flush and the error census.


def test_the_sidecar_NAME_takes_the_LAST_extension_and_a_dotless_stream_keeps_its_whole_name(tmp_path):
    """`…_PPG.txt` -> `…_PPGRUNS.txt`, from the LAST dot, so a stream whose own name carries a dot
    (`…_PPG.raw.txt`) keeps that name and still gets its sidecar beside it. A path with no dot at all
    is a name and not an extension: the tag goes on the END, and nothing is reordered."""
    d = tmp_path / "captures"
    d.mkdir()
    multi = _RunSidecar(str(d / "Wellue_O2Ring_PPG.raw.txt"), "ppg1", T_STUCK)
    multi.close()
    assert multi.path == str(d / "Wellue_O2Ring_PPG.rawRUNS.txt"), multi.path
    dotless = _RunSidecar(str(d / "Wellue_O2Ring_PPG"), "ppg1", T_STUCK)
    dotless.close()
    assert dotless.path == str(d / "Wellue_O2Ring_PPGRUNS"), dotless.path
    assert os.path.exists(multi.path) and os.path.exists(dotless.path)


def test_a_sidecar_that_already_holds_ONE_BYTE_is_a_resume_and_is_never_re_headered(tmp_path):
    """The file's own SIZE answers the resume question, and every size above zero answers it the same
    way. A crash between the open and the 64 KB flush leaves a short file; truncating it would throw
    away the rows it did get. One byte is a resume, and a resumed file states its rule once."""
    runs = tmp_path / "R_PPGRUNS.txt"
    runs.write_text("x")  # one byte, no newline — the shortest non-empty file there is
    sc = _RunSidecar(str(tmp_path / "R_PPG.txt"), "ppg1", T_STUCK)
    sc.close()
    txt = runs.read_text()
    assert txt.startswith("x"), f"the byte that was there is gone, so the open was w, not a: {txt[:40]!r}"
    assert "rule=stuck" not in txt, "a second header: the resumed file was read as a fresh one"
    assert txt.rstrip().endswith("channels=0"), txt[-60:]


def test_the_header_NAMES_every_annotation_value_the_sidecar_was_given(tmp_path):
    """The header publishes the parameters that shaped the rows, so a reader never has to infer the
    rule from the rows. The annotation values are one of them: they are the values the merge may
    bridge, and an empty set says `none` rather than leaving the field off."""
    sc = _RunSidecar(str(tmp_path / "A_PPG.txt"), "ppg1", T_STUCK, frozenset({0, 199}))
    sc.close()
    assert " annotations=0,199 " in open(sc.path).readline(), open(sc.path).readline()
    bare = _RunSidecar(str(tmp_path / "B_PPG.txt"), "ppg1", T_STUCK)
    bare.close()
    assert " annotations=none " in open(bare.path).readline()


def test_the_recent_window_is_BOUNDED_by_the_widest_before_window_a_span_can_need(tmp_path):
    """The deque behind the `before` side is bounded, and the bound is a span's own longest reach:
    one bracket window, plus twice the longest run the stream can report. A night is 3 M samples, so
    an unbounded deque is the whole night in memory; a bound shorter than that reach reads `before`
    off samples that are no longer there."""
    wide = _RunSidecar(str(tmp_path / "W_PPG.txt"), "ppg1", 300)
    _feed_seq(wide, list(range(2000)))
    assert len(wide._recent["channel 0"]) == BRACKET_WINDOW + 2 * 300
    wide.close()
    narrow = _RunSidecar(str(tmp_path / "N_PPG.txt"), "ppg1", 4)
    _feed_seq(narrow, list(range(2000)))
    assert len(narrow._recent["channel 0"]) == BRACKET_WINDOW + 2 * T_STUCK, "a short min_run still reaches T_STUCK"
    narrow.close()


def test_a_sidecar_whose_OPEN_FAILED_stays_SHUT_and_counts_that_once(tmp_path):
    """A sidecar that could not open its own file is shut, and the handle says so. Feeding it is then
    a no-op: one error, from the open, and never a second one per sample. The counter is the only
    witness the process leaves, so an error it reports twice reads as two different failures."""
    (tmp_path / "E_PPGRUNS.txt").mkdir()  # the sidecar's path is taken, by a directory
    sc = _RunSidecar(str(tmp_path / "E_PPG.txt"), "ppg1", 4)
    assert sc._fh is None and sc.errors == 1
    _feed_seq(sc, [5, 5, 5, 5, 7])
    sc.close()
    assert sc.errors == 1, "the shut sidecar was written to anyway"
    assert (tmp_path / "E_PPGRUNS.txt").is_dir()


# ── THE SEAM every detector writes through: the stamp, the census, the class in force ──────────────


def test_emit_run_STAMPS_each_row_from_the_span_it_was_given_and_counts_every_row(tmp_path):
    """A row's first column is the span's OWN host stamp, from the recording's axis (Clock Contract
    §7), and never a clock read at write time — an empty stamp column cannot be joined to anything.
    `runs` is the census of rows the seam wrote, which is the number the final line publishes."""
    sc = _RunSidecar(str(tmp_path / "S_PPG.txt"), "ppg1", 4)
    sc.klass["channel 0"] = "variable"
    stamps = [T0 + _dt.timedelta(seconds=k) for k in range(3)]
    for k, st in enumerate(stamps):
        sc.emit_run("channel 0", 100 + k, k, 5, 40.0, 1, "rail-run", st)
    sc._fh.flush()
    assert [r[0] for r in _rows(sc.path)] == [writers._phone_ts(s) for s in stamps]
    assert sc.runs == 3, "the row census counts one per row written"
    sc.close()


def test_a_span_AT_the_stuck_length_is_published_even_where_the_class_is_held(tmp_path):
    """A held channel's short runs ARE its sampling cadence, so they are dropped. T_STUCK identical
    samples is 20 s of one value at 10 Hz, which is the failure this file exists for and never a
    cadence — so the floor is the length ITSELF: one sample below it the hold class speaks, AT it
    nothing does. Measured over 3.16 M samples: every non-sentinel run >= 200 was the failure mode."""
    sc = _RunSidecar(str(tmp_path / "T_PPG.txt"), "ppg1", 4)
    sc.klass["channel 0"] = "held"
    sc.emit_run("channel 0", 100, 0, T_STUCK, 1600.0, 1, "stuck", T0)
    sc.emit_run("channel 0", 100, 1, T_STUCK - 1, 1592.0, 1, "stuck", T0)
    sc._fh.flush()
    assert [r[4] for r in _rows(sc.path)] == [str(T_STUCK)], "the floor moved off T_STUCK"
    assert sc.runs == 2, "both spans were examined, and one of them was published"
    sc.close()


def test_a_row_that_names_NO_window_is_judged_by_the_class_IN_FORCE(tmp_path):
    """An external detector (a back-check) names no window, so no window verdict can speak for its
    row: the class in force on the channel decides it, now. Read the window map instead and the
    lookup finds nothing there, so the row waits for a verdict that is never coming."""
    sc = _RunSidecar(str(tmp_path / "U_PPG.txt"), "ppg1", 4)
    sc.klass["channel 0"] = "variable"
    sc.emit_run("channel 0", 100, 0, 5, 40.0, 1, "rail-run", T0)
    sc._fh.flush()
    assert len(_rows(sc.path)) == 1, "the class in force was not consulted"
    assert sc._buf == {}, "a decided channel's row was held back"
    sc.klass["channel 0"] = "held"
    sc.emit_run("channel 0", 100, 1, 5, 40.0, 1, "rail-run", T0)
    sc._fh.flush()
    assert len(_rows(sc.path)) == 1, "a held channel's short span was published"
    sc.close()


def test_a_window_LESS_row_waits_for_the_FILE_to_end_never_for_a_windows_verdict(tmp_path):
    """The bucket a window-less row waits in is one that no window decision can drain: window numbers
    start at 0 and climb, and a decision drains its own number alone. Share the bucket with a real
    window and that window's verdict speaks for a row it never saw; key it on the window itself and
    the bucket holds two kinds of key, which the release loop cannot order."""
    sc = _RunSidecar(str(tmp_path / "V_PPG.txt"), "ppg1", 4)
    t0 = _dt.datetime(2026, 9, 19, 18, 40, 49)
    sc.emit_run("channel 0", 77, "", 6, 48.0, 1, "rail-run", t0)  # no window, and nothing decided yet
    assert sc.runs == 1 and sc._buf, "an undecided channel's row is held, not dropped"
    lengths = [5 if k % 3 == 0 else 1 for k in range(128)] + [5, 1]
    seq = []
    for k, n in enumerate(lengths):
        seq += [10_000 + k] * n
    _feed_seq(sc, seq, t0=t0)  # 129 closed runs: window 0 decides at 64, window 1 at 128
    assert len(sc._wclass["channel 0"]) == 2 and sc.klass["channel 0"] == "variable"
    sc.close()
    rows = _rows(sc.path)
    rail = [i for i, r in enumerate(rows) if r[7] == "rail-run"]
    assert sc.errors == 0, "the release loop could not order its own buckets"
    assert len(rail) == 1, f"the window-less row was published once: {rail}"
    assert all(r[7] == "stuck" for r in rows[: rail[0]]) and rail[0] > 2
    assert len(rows) - rail[0] - 1 == 1, "only the span still waiting for ITS window follows it"


# ── TEARDOWN: what the last flush publishes, and what it counts ────────────────────────────────────


def test_a_GAP_run_left_at_the_END_reports_whether_IT_ran_to_the_end(tmp_path):
    """`closed` reports whether THE SPAN reached the end of the recording, not whether it happened to
    be in the merge pipeline at teardown. A candidate interruption still open at EOF ran to the end
    (`closed=0`); one that genuinely ended before it, and is only here because the value it
    interrupted never resumed, is closed (`closed=1`). The second state is reached by hand below: the
    pipeline drains `_gap` whenever another run closes, so a real stream leaves only the first."""
    t0 = _dt.datetime(2026, 9, 19, 18, 40, 49)
    eof = _RunSidecar(str(tmp_path / "G_PPG.txt"), "ppg1", 4, frozenset({9999}))
    _feed_seq(eof, [5] * 4 + [9999] * 5, t0=t0)
    eof.close()
    gap = [r for r in _rows(eof.path) if r[2] == "9999"]
    assert gap == [
        [
            writers._phone_ts(t0 + _dt.timedelta(milliseconds=8 * 4)),
            "channel 0",
            "9999",
            "4",
            "5",
            "32.0",
            "0",
            "stuck",
            "unavailable/unavailable",
            "none",
        ]
    ], _rows(eof.path)
    ended = _RunSidecar(str(tmp_path / "H_PPG.txt"), "ppg1", 4, frozenset({9999}))
    # The last cell is the run's OWN sample count, which equals `n` for a run with no interruption.
    ended._gap["channel 0"] = [9999, 7, 5, t0, t0 + _dt.timedelta(milliseconds=32), False, "flat", 5]
    ended.close()
    assert _rows(ended.path) == [
        [writers._phone_ts(t0), "channel 0", "9999", "7", "5", "32.0", "1", "stuck", "flat/unavailable", "none"]
    ], _rows(ended.path)


def test_a_channel_that_completed_NO_window_says_so_and_RELEASES_what_it_buffered(tmp_path):
    """Fewer than one window of runs in the whole recording is too little evidence to classify, and
    suppressing on weak evidence would be the worst default: a quiet night with one long stuck run is
    exactly that case, and it is the case the file exists for. So the rows go out and the file says
    the class is `undecided`, how many runs it had to decide on, and what it examined — for a channel
    that buffered rows, for one that produced none, and for a detector that only ever emitted."""
    t0 = _dt.datetime(2026, 9, 19, 18, 40, 49)
    sc = _RunSidecar(str(tmp_path / "Y_PPG.txt"), "ppg1", 4)
    sc.emit_run("channel 9", 77, "", 6, 48.0, 1, "rail-run", t0)  # an external detector: never fed
    _feed_seq(sc, [1, 1, 2, 2, 3, 3, 3, 3, 3], t0=t0)
    _feed_seq(sc, [1, 1, 2, 2], channel="channel 1", t0=t0)  # runs, and none of them reportable
    sc.close()
    lines = open(sc.path).read().splitlines()
    for channel, runs in (("channel 0", 3), ("channel 1", 2), ("channel 9", 0)):
        assert f"# stream=ppg1 channel={channel} class=undecided decided_at={runs}runs reason=too-few-runs" in lines, (
            f"{channel} never said what it decided on"
        )
    assert (
        "# final channel=channel 0 total_runs=3 mean_run=3.00 merges=0 examined=9 class=undecided windows=0 transitions=0 partial=0"
        in lines
    ), lines
    assert (
        "# final channel=channel 1 total_runs=2 mean_run=2.00 merges=0 examined=4 class=undecided windows=0 transitions=0 partial=0"
        in lines
    ), lines
    assert [r[2] for r in _rows(sc.path)] == ["77", "3"], "every buffered row was released once"


def test_the_release_loop_reaches_EVERY_channel_not_only_the_first_decided_one(tmp_path):
    """One channel's verdict releases one channel's rows. A decided channel and an undecided one in
    the same file are two different releases, and the loop owes both: a stream where one channel
    classified and another never completed a window is the ring's ordinary shape (ppg1 and accraw)."""
    t0 = _dt.datetime(2026, 9, 19, 18, 40, 49)
    sc = _RunSidecar(str(tmp_path / "Z_PPG.txt"), "ppg1", 4)
    seq = []
    for k, n in enumerate([5 if k % 3 == 0 else 1 for k in range(65)] + [5, 1]):
        seq += [10_000 + k] * n
    _feed_seq(sc, seq, t0=t0)  # 64 closed runs decide window 0, then a span waits in window 1
    assert sc.klass["channel 0"] == "variable" and sc._pending["channel 0"], sc._pending
    _feed_seq(sc, [7] * 5, channel="channel 1", t0=t0)
    sc.close()
    lines = open(sc.path).read().splitlines()
    assert "# stream=ppg1 channel=channel 1 class=undecided decided_at=1runs reason=too-few-runs" in lines, (
        "the undecided channel was never reached"
    )
    assert [r[2] for r in _rows(sc.path) if r[2] == "7"] == ["7"], "its span was never published"
    assert any(ln.startswith("# final channel=channel 0 ") and ln.endswith(" partial=1") for ln in lines), (
        "the partial window the decided channel ended on is not named"
    )


def test_every_FAILED_WRITE_at_TEARDOWN_is_counted_and_NEVER_overwritten(tmp_path):
    """`errors` is the only place a swallowed exception is ever published, and the counter lives in
    memory until the final line formats it — so a count that assigns instead of adding reports the
    last failure as the only one. The three teardown attempts are separate on purpose: the channel
    finals, the trailer that says the file LOOKED, and the handle close."""
    sc = _RunSidecar(str(tmp_path / "F2_PPG.txt"), "ppg1", 4)
    sc.feed("channel 0", [], T0)  # an unhashable sample: the annotation test raises, and is counted
    sc.feed("channel 0", [], T0)
    assert sc.errors == 2, "each swallowed sample is its own count"
    sc._fh.close()

    class _Boom:
        def write(self, _s):
            raise OSError("no space left on device")

        def close(self):
            raise OSError("no space left on device")

    sc._fh = _Boom()
    sc.close()
    assert sc.errors == 5, "two feeds, the channel finals, the trailer and the handle close"
    assert sc._fh is None


def _cycling(n_samples: int, n_distinct: int = BRACKET_VARIED_MIN - 1) -> list:
    """`n_samples` values that cycle through `n_distinct` of them: no two neighbours equal, so every
    run is length 1, and any BRACKET_WINDOW-wide slice holds exactly `n_distinct` distinct values —
    one short of `varied`. A single planted value anywhere in a slice tips THAT slice to `varied`,
    which is what makes the window's own edges readable from the row the sidecar writes."""
    base = list(range(100, 100 + n_distinct))
    return [base[i % n_distinct] for i in range(n_samples)]


def test_the_BEFORE_window_is_taken_from_the_spans_OWN_sample_count_never_one_sample_in(tmp_path):
    """`_before_from_recent(channel, own)` reads the window that ENDS `own` samples back from the tail
    of the deque, and `own` is how many of the span's own samples are sitting there. The window is
    therefore decided ONCE, at the sample where the run first becomes reportable — at any earlier
    sample `own` would be smaller and the window would reach one sample further into the span.

    An ANNOTATION-valued span is the case that separates the two: its samples never enter the deque
    (`_note_sample` drops annotation values), so the deque does not slide under the run and the
    moment of the decision is visible in the window's edges.

    Robust to the offset rule itself: the planted value sits BOTH at the first index the window
    reaches today (own=n-1) and at the last index it would reach if the span's absent samples were
    one day counted as 0, so both readings are `varied` and only a window decided one sample into the
    span (own=1) reads `flat`."""
    seq = _cycling(400)
    seq[22] = 7777  # the first sample of the window as it is taken today (own = min_run - 1 = 3)
    seq[399] = 7777  # the last sample before the span: in the window under own = 0, never under own = 1
    sc = _RunSidecar(str(tmp_path / "A_PPG.txt"), "ppg1", 4, frozenset({9999}))
    t0 = _dt.datetime(2026, 9, 19, 18, 40, 49)
    _feed_seq(sc, seq + [9999] * 5, t0=t0)
    sc.close()
    assert sc.errors == 0
    assert _rows(sc.path) == [
        [
            writers._phone_ts(t0 + _dt.timedelta(milliseconds=8 * 400)),
            "channel 0",
            "9999",
            "400",
            "5",
            "32.0",
            "0",
            "stuck",
            "varied/unavailable",
            "none",
        ]
    ], _rows(sc.path)


def test_the_BEFORE_window_reaches_the_sample_beside_the_span_never_two_short_of_it(tmp_path):
    """The other edge of the same rule. `own` counts the span's own samples and nothing more: one too
    many drops the samples NEAREST the span, which are the ones that describe what the signal was
    doing as the span began — the whole reason the window is read.

    The planted value sits two samples inside the near edge, so it is in the window under the offset
    taken today AND under own = 0, and out of it only when `own` overshoots."""
    seq = _cycling(400)
    seq[396] = 7777
    sc = _RunSidecar(str(tmp_path / "B_PPG.txt"), "ppg1", 4, frozenset({9999}))
    _feed_seq(sc, seq + [9999] * 5)
    sc.close()
    assert sc.errors == 0
    assert [(r[2], r[4], r[8]) for r in _rows(sc.path)] == [("9999", "5", "varied/unavailable")]


def test_only_a_REAL_sample_value_enters_the_recent_window_never_a_placeholder(tmp_path):
    """Every sample the deque keeps is the value that was measured. A placeholder in its place is not
    a quiet window — it is an EXTRA distinct value (§∅: absence is never a value), and it would tip a
    flat window to `varied` on the strength of a sample that was never read.

    Read through a repeat: the window below holds one doubled run, so a placeholder standing in for
    the second half of it makes the difference between `flat` and `varied`."""
    seq = _cycling(400)
    seq[200] = seq[199]  # one doubled run inside the window: a sample fed as a REPEAT, not as a new run
    sc = _RunSidecar(str(tmp_path / "C_PPG.txt"), "ppg1", 4)
    _feed_seq(sc, seq + [555] * 4)
    sc.close()
    assert sc.errors == 0
    assert [(r[2], r[4], r[8]) for r in _rows(sc.path)] == [("555", "4", "flat/unavailable")]


def test_a_span_reportable_ONLY_BY_MERGING_reads_its_window_at_the_MERGE_not_at_its_first_sample(tmp_path):
    """The one path where the window is NOT decided in `feed`: three components, none of them
    reportable alone, joined across short annotation gaps into one span that is. `_close_run` captures
    `before` there, at the merge, because the window has to be measured against the whole span's own
    samples — a window decided at the first component's second sample reads two samples further into
    the span.

    THE COUNT IS THE SPAN'S COMPONENTS, never its `n`. The interrupting samples never entered the
    deque, so a count through `n` pushes the window `gapsum` samples early (2 here: two one-sample
    gaps precede the merge that captures it) and drops the samples NEAREST the span. The planted value
    sits on the sample beside the span: in the window under the component count, outside it under `n`.
    """
    seq = _cycling(400)
    seq[399] = 7777  # the sample beside the span: in the window under the component count alone
    sc = _RunSidecar(str(tmp_path / "D_PPG.txt"), "ppg1", 10, frozenset({9999}))
    t0 = _dt.datetime(2026, 9, 19, 18, 40, 49)
    _feed_seq(sc, seq + [555, 555, 9999] * 3 + [555, 555], t0=t0)
    sc.close()
    assert sc.errors == 0
    assert sc._merges == {"channel 0": 3}, sc._merges
    assert _rows(sc.path) == [
        [
            writers._phone_ts(t0 + _dt.timedelta(milliseconds=8 * 400)),
            "channel 0",
            "555",
            "400",
            "11",  # the whole span, interrupting samples included: what was not measured
            "80.0",
            "0",
            "stuck",
            "varied/unavailable",
            "none",
        ]
    ], _rows(sc.path)


def test_the_window_of_a_MERGED_span_stops_at_the_span_and_never_reaches_INTO_it(tmp_path):
    """The other edge of the same count. Counting the span's components too LOW walks the window
    forward into the span itself, and the span's own value then decides the class of the samples
    before it — a window that reads the span is not a window before the span.

    Nothing is planted here. The cycling samples hold one value short of `varied`, and the span's
    value is a twentieth one, so the window reads `flat` only while it stops at the span. Any count
    that reaches even one sample in reads `varied`."""
    seq = _cycling(400)
    sc = _RunSidecar(str(tmp_path / "E_PPG.txt"), "ppg1", 10, frozenset({9999}))
    t0 = _dt.datetime(2026, 9, 19, 18, 40, 49)
    _feed_seq(sc, seq + [555, 555, 9999] * 3 + [555, 555], t0=t0)
    sc.close()
    assert sc.errors == 0
    assert _rows(sc.path) == [
        [
            writers._phone_ts(t0 + _dt.timedelta(milliseconds=8 * 400)),
            "channel 0",
            "555",
            "400",
            "11",
            "80.0",
            "0",
            "stuck",
            "flat/unavailable",
            "none",
        ]
    ], _rows(sc.path)


# ── CLOCK_GAP_RULE · absence on the ring's stamped ~1 Hz SpO2 stream (decision, board #11414) ────────
#
# The ring drops a ROW, never a value. A census over all 68 night folders on the capture-host read 0
# blank `Oxygen Level` cells in 1,514,501 rows, and 611 constant runs reach T_STUCK while every one of
# them holds a value in 93-98 % SpO2. No value rule can judge this column, so this sidecar judges the
# stamps. Every test below plants a KNOWN gap, for the reason the top of this file states.


def _clock(tmp_path, offsets_s, name="ring_SPO2.csv", **kw):
    """Feed stamps at `offsets_s` seconds from T0, close, and return the sidecar with its own path."""
    sc = writers._ClockGapSidecar(str(tmp_path / name), "spo2", **kw)
    for s in offsets_s:
        sc.stamp_step(T0 + _dt.timedelta(seconds=s))
    sc.close()
    return sc, sc.path


def test_a_three_second_stamp_step_writes_one_row_that_counts_the_absent_rows(tmp_path):
    """The minimum gap is 3 s, so 2 -> 5 is the first step that publishes. It holds 2 absent rows."""
    sc, p = _clock(tmp_path, [0, 1, 2, 5])
    (row,) = _rows(p)
    assert (row[1], row[4], row[5], row[6], row[7]) == ("spo2", "2", "3000.0", "1", "clock-gap")
    assert float(row[3]) - float(row[2]) == 3000.0, "`value` and `first_index` bracket the gap in ms"
    assert "examined=3 rows=1 unexamined=1 backward=0 errors=0" in open(p).read()


def test_the_jitter_band_under_three_seconds_writes_nothing_and_the_next_gap_still_does(tmp_path):
    """Steps of 0 s and 2 s nearly cancel over the census (29,241 and 31,303 of 1,514,501 rows), so
    they are the poll jitter of a 1 Hz loop. A 2 s minimum would publish 31,538 jitter rows per 68
    nights. The 4 -> 7 step is the control: a rule that matched nothing would also write no row."""
    sc, p = _clock(tmp_path, [0, 2, 2, 4, 7])
    assert [r[5] for r in _rows(p)] == ["3000.0"]
    assert (sc.steps, sc.runs) == (4, 1), "a step under the minimum is EXAMINED, never skipped"


def test_the_first_stamp_has_nothing_to_step_from_and_is_never_a_gap(tmp_path):
    """A file's first row cannot be late. Counting it as a gap would open every night with one."""
    sc, p = _clock(tmp_path, [0])
    assert _rows(p) == []
    assert "examined=0 rows=0 unexamined=1" in open(p).read()


def test_a_backward_stamp_is_counted_and_writes_no_row(tmp_path):
    """A host clock that steps back is never absence. `backward` says the file saw one, and the next
    step runs from the backward stamp rather than from the high-water mark."""
    sc, p = _clock(tmp_path, [0, 10, 4, 5])
    assert [r[4] for r in _rows(p)] == ["9"], "only the 0 -> 10 gap publishes, holding 9 absent rows"
    assert (sc.steps, sc.backward) == (2, 1)
    assert "backward=1" in open(p).read()


def test_a_fractional_gap_counts_whole_periods_only(tmp_path):
    """3.5 s holds 2 absent rows at 1 Hz, not 2.5: `n_samples` counts ROWS, and `dur_ms` the duration."""
    sc, p = _clock(tmp_path, [0, 3.5])
    (row,) = _rows(p)
    assert (row[4], row[5]) == ("2", "3500.0")


def test_the_minimum_gap_is_a_parameter_and_the_header_names_the_value_in_force(tmp_path):
    """A reader of the file must not have to guess the cut. A 5 s step is silent under a 10 s minimum."""
    sc, p = _clock(tmp_path, [0, 5, 16], min_gap_s=10)
    assert [(r[4], r[5]) for r in _rows(p)] == [("10", "11000.0")]
    assert "min_gap_s=10 period_s=1" in open(p).read()


def test_a_resumed_clock_gap_file_writes_no_second_header_and_its_first_stamp_is_unexamined(tmp_path):
    """A reconnect reopens the file. The 1 -> 600 step crosses the resume, so the sidecar judges it
    never: the rows between the two runs are the writer's absence, not the ring's."""
    _clock(tmp_path, [0, 1])
    sc, p = _clock(tmp_path, [600, 601])
    text = open(p).read()
    assert text.count("Phone timestamp;stream;") == 1
    assert text.count("rule=clock-gap min_gap_s=") == 1
    assert _rows(p) == []
    assert text.rstrip().endswith("examined=1 rows=0 unexamined=1 backward=0 errors=0")


def test_the_clock_gap_file_is_named_from_the_last_dot_and_a_name_with_no_dot_gets_a_suffix(tmp_path, monkeypatch):
    """`a.b/ring_SPO2.csv` keeps its directory, and a name with no dot takes `RUNS` at its end."""
    monkeypatch.chdir(tmp_path)
    (tmp_path / "a.b").mkdir()
    named = writers._ClockGapSidecar("a.b/ring_SPO2.csv", "spo2")
    assert named.path == "a.b/ring_SPO2RUNS.csv"
    named.close()
    sc = writers._ClockGapSidecar("f", "spo2")
    assert sc.path == "fRUNS"
    sc.close()
    assert open("fRUNS").read().startswith("# stream=spo2 rule=clock-gap ")


def test_a_clock_gap_file_that_cannot_open_counts_one_error_and_takes_no_step(tmp_path):
    """A sidecar is an annotation. One that cannot open must never stop the night's capture."""
    sc = writers._ClockGapSidecar(str(tmp_path / "absent-dir" / "ring_SPO2.csv"), "spo2")
    assert (sc._fh, sc.errors) == (None, 1)
    sc.stamp_step(T0)
    sc.close()
    assert (sc.steps, sc.runs, sc.unexamined, sc.errors) == (0, 0, 0, 1)


def test_a_clock_gap_write_that_raises_is_counted_and_never_ends_the_recording(tmp_path):
    sc = writers._ClockGapSidecar(str(tmp_path / "x_SPO2.csv"), "spo2")
    real = sc._fh

    class _Boom:
        def write(self, _):
            raise OSError("disk")

        def close(self):
            raise OSError("disk")

    sc._fh = _Boom()
    sc.stamp_step(T0)
    sc.stamp_step(T0 + _dt.timedelta(seconds=4))
    sc.stamp_step(T0 + _dt.timedelta(seconds=8))
    assert (sc.errors, sc.runs, sc.steps) == (2, 0, 2)  # each failed write counts once
    sc.close()
    assert sc.errors == 3 and sc._fh is None
    sc.stamp_step(T0 + _dt.timedelta(seconds=12))  # a closed sidecar takes no more steps
    assert sc.steps == 2
    real.close()


def test_the_clock_gap_sidecar_builds_none_of_the_stuck_rules_run_state(tmp_path):
    """No value rule can read this column, so `feed` is never wired here. The deque and the per-channel
    run state of the `stuck` rule are deliberately absent, and an edit that feeds a sample trips this."""
    sc = writers._ClockGapSidecar(str(tmp_path / "s_SPO2.csv"), "spo2")
    for attr in ("_open", "_idx", "_recent", "min_run", "klass"):
        assert not hasattr(sc, attr), f"the stuck rule's `{attr}` is not built on a clock-gap sidecar"
    assert "spo2" not in RUN_MIN_BY_STREAM, "no value rule reads the ring's SpO2 column"
    sc.close()


# ── THE MERGE PIPELINE'S OWN COLUMNS (OB-1) ───────────────────────────────────────────────────
# Every test below reads a column that only ONE line of the pipeline writes: the `stream`, `closed`
# and `bracket` fields of a stale row, the before-half a merge keeps or recomputes, the after-seed
# the following run supplies, and the window histogram the verdict line publishes as ratios. A row
# count alone cannot see any of them, which is why each one is asserted by its own field here.


def _ck_feed(sc, value, n, i, channel="channel 0"):
    """`n` samples of one value on one channel, continuing the host axis at `i`."""
    for _ in range(n):
        sc.feed(channel, value, _phone(i))
        i += 1
    return i


def test_a_stale_short_run_reaches_the_rows_as_a_span_of_its_own(tmp_path):
    """The held value did NOT resume, so the short annotation run between them was ordinary signal.
    It is emitted as its own span, and this pins the four arguments that emit says about it: the
    channel it belongs to, that it CLOSED, and that its after-window was observed rather than
    guessed. A run short of `min_run` leaves no row at all, so the whole emit was unasserted."""
    sc = _RunSidecar(str(tmp_path / "ST_PPG.txt"), "ppg1", 4, frozenset({156}))
    i = _ck_feed(sc, 0, 20, 0)
    i = _ck_feed(sc, 156, 5, i)  # a declared annotation value, held as a candidate gap
    i = _ck_feed(sc, 90, 400, i)  # a third value: the held 0 never resumed
    sc.close()
    rows = _rows(sc.path)
    assert sc.errors == 0, "the stale emit raised and the isolation counted it"
    assert sorted(r[2] for r in rows) == ["0", "156", "90"]
    held = [r for r in rows if r[2] == "156"]
    assert len(held) == 1, "the stale run is emitted exactly once, as a span of its own"
    stale = held[0]
    assert stale[1] == "channel 0", "the stale span belongs to the channel it was fed on"
    assert stale[4] == "5"
    assert stale[6] == "1", "it ended at a value change, so it closed"
    assert stale[8] == "unavailable/flat", "the following run's 400 samples ARE its after-window"


def test_a_merge_keeps_the_before_window_the_first_component_already_classified(tmp_path):
    """`before` is recomputed at a merge ONLY when neither component reached `min_run` alone. Here
    the first component reached it, so its own classification stands. Recomputing instead reads the
    deque `own_before` samples early, and with both components long the window is no longer there:
    the span then reports `unavailable` over a stretch that WAS examined."""
    sc = _RunSidecar(str(tmp_path / "MB_PPG.txt"), "ppg1", 200, frozenset({156}))
    i = 0
    for k in range(500):  # a varied history: 25 distinct values, so the before-side is `varied`
        sc.feed("channel 0", 300 + k % 25, _phone(i))
        i += 1
    i = _ck_feed(sc, 7, 200, i)  # reaches min_run alone and classifies its own before-window
    i = _ck_feed(sc, 156, 3, i)
    i = _ck_feed(sc, 7, 230, i)  # 430 own samples: a recompute would find only 345 before them
    i = _ck_feed(sc, 50, 400, i)
    sc.close()
    span = [r for r in _rows(sc.path) if r[2] == "7"]
    assert sc.errors == 0 and len(span) == 1
    assert span[0][4] == "433", "the span counts the interrupting samples too"
    assert span[0][8] == "varied/flat"


def test_a_span_that_only_a_merge_makes_reportable_states_its_before_window(tmp_path):
    """The boundary case of the same line: the merged span lands EXACTLY on `min_run`. Neither
    component was reportable, so nothing captured `before` and the merge owes it. A strict
    comparison here leaves the span's before-side `unavailable` with the window in hand."""
    sc = _RunSidecar(str(tmp_path / "MX_PPG.txt"), "ppg1", 5, frozenset({156}))
    i = 0
    for k in range(380):
        sc.feed("channel 0", 300 + k % 25, _phone(i))
        i += 1
    i = _ck_feed(sc, 7, 2, i)
    i = _ck_feed(sc, 156, 1, i)
    i = _ck_feed(sc, 7, 2, i)  # 2 + 1 + 2 = 5, the floor itself
    i = _ck_feed(sc, 50, 400, i)
    sc.close()
    span = [r for r in _rows(sc.path) if r[2] == "7"]
    assert sc.errors == 0 and len(span) == 1
    assert span[0][4] == "5"
    assert span[0][8] == "varied/flat"


def test_an_interruption_of_exactly_the_bound_is_still_one_span(tmp_path):
    """`_ANNOTATION_GAP_MAX` = 8 is inclusive, and the corpus measured the max interruption at 6.
    A strict bound here splits the span at exactly 8: the two halves fall below `min_run` and
    vanish, and the interruption itself is published as the only span of the stretch."""
    sc = _RunSidecar(str(tmp_path / "GB_PPG.txt"), "ppg1", 5, frozenset({156}))
    i = _ck_feed(sc, 7, 3, 0)
    i = _ck_feed(sc, 156, 8, i)
    i = _ck_feed(sc, 7, 3, i)
    i = _ck_feed(sc, 50, 400, i)
    sc.close()
    rows = _rows(sc.path)
    assert sc.errors == 0
    assert [r[2] for r in rows if r[2] != "50"] == ["7"], "the annotation run is no span of its own"
    assert [r for r in rows if r[2] == "7"][0][4] == "14"


def test_an_annotation_run_after_a_span_seeds_no_after_window(tmp_path):
    """The run that follows a span supplies its after-samples — unless that run is an annotation
    run, whose values `_note_sample` never admits. Seeding from it would publish `flat` over a
    stretch of marker values that were never signal, and here nothing else follows, so the honest
    after-side is `unavailable`."""
    sc = _RunSidecar(str(tmp_path / "AS_PPG.txt"), "ppg1", 5, frozenset({156}))
    i = _ck_feed(sc, 7, 10, 0)
    i = _ck_feed(sc, 156, 400, i)  # too long to be a gap, so it follows the span as a run
    sc.close()
    span = [r for r in _rows(sc.path) if r[2] == "7"]
    assert sc.errors == 0 and len(span) == 1
    assert span[0][8] == "unavailable/unavailable"


def test_the_after_seed_repeats_the_following_runs_value_not_its_index(tmp_path):
    """The seed is the following run's VALUE repeated. Its first_index is the other candidate in
    that row, and on a sidecar that cannot read the stream's base the index is the ABSENT form `""`
    — a value no sample ever carries, so seeding from it adds a distinct entry and tips a 19-value
    after-window over the `varied` threshold."""
    sc = _RunSidecar(str(tmp_path / "SI_PPG.txt"), "ppg1", 5, frozenset({156}))
    i = _ck_feed(sc, 7, 10, 0)
    i = _ck_feed(sc, 310, 3, i)  # a short follower: 3 seeded samples, 372 observed after them
    vals = [320 + k for k in range(18)] + [310]  # 19 distinct, one below BRACKET_VARIED_MIN
    assert len(set(vals)) == BRACKET_VARIED_MIN - 1
    for k in range(BRACKET_WINDOW - 3):
        sc.feed("channel 0", vals[k % 19], _phone(i))
        i += 1
    sc.close()
    span = [r for r in _rows(sc.path) if r[2] == "7"]
    assert sc.errors == 0 and len(span) == 1
    assert span[0][8] == "unavailable/flat"


def test_the_window_histogram_counts_each_run_once(tmp_path):
    """The verdict line publishes the window histogram as ratios: the mean run length, the dominant
    adjacent pair, and that pair's share. One window of 63 two-sample runs and one 40-sample run
    reads 2.6 / 2,3 / 0.984. A count that starts at 1, or that subtracts, moves the mean or loses
    the dominant pair, and the class the line states is decided on those numbers."""
    sc = _RunSidecar(str(tmp_path / "WH_PPG.txt"), "ppg1", 5)
    i = _ck_feed(sc, 11, 40, 0)
    pair = (22, 11)
    for k in range(HELD_WARMUP_RUNS + 1):  # 65 runs: 64 of them are emitted and decide the window
        i = _ck_feed(sc, pair[k % 2], 2, i)
    sc.close()
    verdicts = [ln for ln in open(sc.path).read().splitlines() if "top2=" in ln]
    assert verdicts, "the verdict line is the only place the window histogram is readable"
    assert "ratio=2.6 top2=2,3 share=0.984" in verdicts[0]


@pytest.mark.parametrize("second", [200, 400, 700, 2000])
def test_a_merged_span_keeps_the_window_that_PRECEDES_it_however_long_it_grows(tmp_path, second):
    """The samples before a span are at hand when the first interruption comes, and the class is taken
    there. This test asked for `unavailable` until 2026-12-22, on the reason that the deque no longer
    held the window. A span that reaches `min_run` with no interruption also outlives its window in the
    deque, and it publishes the class it took in time. One marker sample is no reason to deny a window
    that this sidecar examined (board #18904)."""
    sc = _RunSidecar(str(tmp_path / "DQ_PPG.txt"), "ppg1", T_STUCK, frozenset({156}))
    i = 0
    for k in range(500):
        sc.feed("channel 0", 300 + k % 25, _phone(i))
        i += 1
    i = _ck_feed(sc, 7, 50, i)  # short of min_run on its own
    i = _ck_feed(sc, 156, 1, i)
    i = _ck_feed(sc, 7, second, i)
    i = _ck_feed(sc, 50, 400, i)
    sc.close()
    span = [r for r in _rows(sc.path) if r[2] == "7"]
    assert sc.errors == 0 and len(span) == 1
    assert span[0][4] == str(51 + second)
    assert span[0][8] == "varied/flat"


def test_a_merged_span_with_too_few_samples_before_it_is_still_unavailable(tmp_path):
    """The control: one sample short of a window before the span, so there was no window to examine."""
    sc = _RunSidecar(str(tmp_path / "DS_PPG.txt"), "ppg1", T_STUCK, frozenset({156}))
    i = 0
    for k in range(BRACKET_WINDOW - 1):
        sc.feed("channel 0", 300 + k % 25, _phone(i))
        i += 1
    i = _ck_feed(sc, 7, 50, i)
    i = _ck_feed(sc, 156, 1, i)
    i = _ck_feed(sc, 7, 400, i)
    i = _ck_feed(sc, 50, 400, i)
    sc.close()
    span = [r for r in _rows(sc.path) if r[2] == "7"]
    assert len(span) == 1 and span[0][8] == "unavailable/flat"


def test_a_merged_span_OF_an_annotation_value_puts_nothing_of_its_own_in_the_deque(tmp_path):
    """Two declared annotation values. The span is of one and the interruption is the other, so the deque
    ends with the one window of signal before the span, and no sample of the span is subtracted."""
    sc = _RunSidecar(str(tmp_path / "TW_PPG.txt"), "ppg1", T_STUCK, frozenset({156, 157}))
    i = 0
    for k in range(BRACKET_WINDOW):
        sc.feed("channel 0", 300 + k % 25, _phone(i))
        i += 1
    i = _ck_feed(sc, 156, 50, i)
    i = _ck_feed(sc, 157, 1, i)
    i = _ck_feed(sc, 156, 400, i)
    i = _ck_feed(sc, 400, 400, i)
    sc.close()
    span = [r for r in _rows(sc.path) if r[2] == "156"]
    assert sc.errors == 0 and len(span) == 1
    assert span[0][4] == "451" and span[0][8] == "varied/flat"


def test_a_span_OF_an_annotation_value_reads_the_window_that_ENDS_the_deque(tmp_path):
    """`_note_sample` drops every annotation value, so a run OF one puts nothing in the deque. The
    before-window therefore ends at the deque's last entry, and `own` is 0. Counting the depth
    through `n` instead walked `min_run - 1` entries back over real signal: with exactly one window
    of signal in hand that reads `unavailable`, and the row then denies a window it holds."""
    sc = _RunSidecar(str(tmp_path / "AN_PPG.txt"), "ppg1", T_STUCK, frozenset({156}))
    i = 0
    for k in range(BRACKET_WINDOW):  # exactly one window, varied, and nothing to spare
        sc.feed("channel 0", 300 + k % 25, _phone(i))
        i += 1
    i = _ck_feed(sc, 156, 250, i)  # the annotation value itself, stuck past min_run
    i = _ck_feed(sc, 400, 400, i)  # closes the span and fills its after-window
    sc.close()
    span = [r for r in _rows(sc.path) if r[2] == "156"]
    assert sc.errors == 0 and len(span) == 1
    assert span[0][4] == "250"
    assert span[0][8] == "varied/flat"


def test_a_span_OF_an_annotation_value_with_NO_deque_is_unavailable_not_an_error(tmp_path):
    """A recording can open on the annotation value. No non-annotation sample has arrived, so the
    channel has no deque at all, and the before-window was never there to examine (§∅). The row
    states `unavailable`, and the sidecar counts no error for a case the rule allows."""
    sc = _RunSidecar(str(tmp_path / "AZ_PPG.txt"), "ppg1", T_STUCK, frozenset({156}))
    i = _ck_feed(sc, 156, 250, 0)
    i = _ck_feed(sc, 400, 400, i)
    sc.close()
    span = [r for r in _rows(sc.path) if r[2] == "156"]
    assert sc.errors == 0 and len(span) == 1
    assert span[0][8] == "unavailable/flat"
