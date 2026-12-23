# tepna-capture — tests/test_muse_motion_wiring.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# THE HEADBAND'S MOTION STREAM: the decoded six-channel stream, its header, and the sidecar that says
# where a gap was.
#
# The capture gap this closes: `muse_athena.motion` decoded tag 0x47 and NO call site read it, so the
# records reached the raw frame file and no decoded stream. A reader needed a tokeniser to see motion
# at all, and nothing could say whether a span of motion was absent or merely never decoded.
#
# Every assertion here is about one of two §∅ lines:
#   · a column never names an axis (brief §2.6 measured the accelerometer on ONE record, brief §4 holds
#     the scales open) — the gravity reading goes BESIDE the file, dated, and the samples stay raw;
#   · absence is out of band — a record-index gap is a sidecar row, never a zero sample, because 0 is a
#     legal accelerometer reading.

import datetime as _dt

import muse_athena as M
import writers

T0 = _dt.datetime(2026, 11, 29, 2, 14, 0)
AT_REST = (16384, 0, 0, 1, 2, 3)  # brief §2.6: 16 384 counts per g on the first field triple


# ── the pure gravity check: it reads the triple and names no axis ─────────────────────────────────────


def test_a_resting_triple_reads_as_one_g():
    assert M.accel_norm_g(AT_REST) == 1.0
    assert M.accel_reads_as_gravity(AT_REST) is True


def test_a_triple_in_motion_reads_as_itself_not_as_a_fault():
    """A headband in motion reads a norm far from 1 g. That is a TRUE reading, not a decode fault, so
    the check answers False and nothing refuses."""
    moving = (16384, 16384, 0, 0, 0, 0)
    assert abs(M.accel_norm_g(moving) - 2**0.5) < 1e-12
    assert M.accel_reads_as_gravity(moving) is False


def test_free_fall_is_a_reading_and_a_short_sample_is_an_ABSENCE():
    """§∅. A norm of 0.0 is a legal reading (free fall), so a sample the function COULD NOT look at
    must answer `None` — never 0.0, which would read as a measurement of stillness in free fall."""
    assert M.accel_norm_g((0, 0, 0, 0, 0, 0)) == 0.0
    assert M.accel_reads_as_gravity((0, 0, 0, 0, 0, 0)) is False
    assert M.accel_norm_g((16384, 0)) is None
    assert M.accel_reads_as_gravity((16384, 0)) is None


def test_CONTROL_no_channel_carries_an_axis_name():
    """Brief §4 forbids naming an axis by channel position. The labels are the file's header columns,
    and a captured byte cannot be corrected, so this is the assertion that keeps the inference out."""
    assert len(M.MOTION_LABELS) == M.MOTION_CHANNELS
    joined = " ".join(M.MOTION_LABELS).lower()
    for axis in ("x", "y", "z", "accel", "gyro", "pitch", "roll", "yaw"):
        assert axis not in joined.split(), M.MOTION_LABELS
    assert M.MOTION_ACCEL_FIELDS < M.MOTION_CHANNELS  # the other three stay unidentified


# ── the header: built from the decoder, in raw counts ────────────────────────────────────────────────


def test_the_header_is_six_wire_numbered_raw_columns_and_both_clocks():
    header = writers.StreamWriter.HEADERS["musemotion"]
    cols = header.split(";")
    assert cols[:2] == ["Phone timestamp", "sensor timestamp [ns]"]
    assert cols[2:] == [f"{c} [raw]" for c in M.MOTION_LABELS]
    assert "[mg]" not in header and "[g]" not in header  # no unit this project has not measured


# ── the sidecar: the basis is named, and a note is a measurement beside the file ──────────────────────


def test_the_motion_sidecar_names_the_counter_it_STEPS_ON():
    """`basis=packet-counter` over record indices would be a false label on a true measurement."""
    assert writers.COUNTER_GAP_BASIS["musemotion"] == "record-index"
    assert writers.COUNTER_GAP_BASIS["muse"] == "packet-counter"
    assert "musemotion" in writers.COUNTER_GAP_STREAMS


def test_a_sidecar_header_carries_its_own_basis(tmp_path):
    p = str(tmp_path / "x_MOTION.txt")
    sc = writers._CounterGapSidecar(p, "musemotion")
    sc.close()
    text = open(str(tmp_path / "x_MOTIONRUNS.txt")).read()
    assert "basis=record-index" in text
    assert "# final rule=counter-gap examined=0 rows=0 unexamined=0 errors=0" in text


def test_an_unlisted_stream_keeps_the_default_basis(tmp_path):
    """CONTROL on the lookup: a stream with no row in the table is still labelled, not left blank."""
    sc = writers._CounterGapSidecar(str(tmp_path / "y_RAW.txt"), "somethingelse")
    sc.close()
    assert "basis=packet-counter" in open(str(tmp_path / "y_RAWRUNS.txt")).read()


def test_a_note_is_one_comment_line_and_never_ends_a_recording(tmp_path):
    sc = writers._CounterGapSidecar(str(tmp_path / "n_MOTION.txt"), "musemotion")
    sc.note("motion-gravity norm_g=1.0000")
    sc.close()
    lines = open(str(tmp_path / "n_MOTIONRUNS.txt")).read().splitlines()
    assert "# motion-gravity norm_g=1.0000" in lines
    assert sc.errors == 0


def test_a_note_on_a_sidecar_that_never_opened_is_dropped_not_raised(tmp_path):
    sc = writers._CounterGapSidecar(str(tmp_path / "z_MOTION.txt"), "musemotion")
    sc.close()  # close sets the handle to None
    sc.note("after close")  # must not raise, and must not count an error
    assert sc.errors == 0


def test_a_note_that_cannot_be_written_is_COUNTED_never_silent(tmp_path):
    """A swallowed error that is not counted reads exactly like a clean run."""
    sc = writers._CounterGapSidecar(str(tmp_path / "e_MOTION.txt"), "musemotion")

    class _Broken:
        def write(self, _text):
            raise OSError("full")

    sc._fh = _Broken()
    sc.note("motion-gravity norm_g=1.0000")
    assert sc.errors == 1
    sc.note("a second note, onto the same full disk")
    # The count ACCUMULATES. An assignment there reads as one failure however many there were, so a
    # sidecar that lost every note would report the same number as one that lost a single note.
    assert sc.errors == 2


# ── the writer: one row per sample, both clocks, the gravity reading noted ONCE ───────────────────────


def _writer(tmp_path, name="m_MOTION.txt"):
    return writers.StreamWriter(str(tmp_path / name), "musemotion", fsync=False)


def test_a_sample_is_written_in_wire_order_with_both_clocks(tmp_path):
    w = _writer(tmp_path)
    w.write_muse_motion(T0, 123_456_789, 7, AT_REST)
    w.close()
    rows = open(str(tmp_path / "m_MOTION.txt")).read().splitlines()
    assert rows[0] == writers.StreamWriter.HEADERS["musemotion"]
    cells = rows[1].split(";")
    assert cells[1] == "123456789"  # the DEVICE clock column, beside the host stamp
    assert cells[2:] == [str(v) for v in AT_REST]


def test_the_gravity_READING_is_noted_once_and_says_what_it_measured(tmp_path):
    w = _writer(tmp_path, "g_MOTION.txt")
    w.write_muse_motion(T0, 1, 7, AT_REST)
    w.write_muse_motion(T0, 2, 8, (0, 0, 0, 0, 0, 0))  # a second sample adds no second note
    w.close()
    notes = [ln for ln in open(str(tmp_path / "g_MOTIONRUNS.txt")).read().splitlines() if "motion-gravity" in ln]
    assert len(notes) == 1, notes
    assert "norm_g=1.0000" in notes[0] and "within_tol=1" in notes[0]
    assert "scope=first-sample" in notes[0] and "fields=1-3" in notes[0]
    assert "counts_per_g=16384" in notes[0]


def test_a_FIRST_sample_too_short_to_check_notes_an_absence_not_a_zero(tmp_path):
    """§∅ at the note as well as at the sample: an unreadable norm is an EMPTY field, never 0.0000,
    and the missing columns are empty, never 0 — which is a legal accelerometer reading."""
    w = _writer(tmp_path, "s_MOTION.txt")
    w.write_muse_motion(T0, 1, 7, (16384, 0))
    w.close()
    note = [ln for ln in open(str(tmp_path / "s_MOTIONRUNS.txt")).read().splitlines() if "motion-gravity" in ln][0]
    assert "norm_g= " in note + " " and "within_tol= " in note + " ", note
    assert "norm_g=0" not in note and "within_tol=0" not in note
    cells = open(str(tmp_path / "s_MOTION.txt")).read().splitlines()[1].split(";")
    assert cells[2:] == ["16384", "0", "", "", "", ""]


def test_a_RECORD_INDEX_gap_is_a_sidecar_row_never_a_zero_sample(tmp_path):
    w = _writer(tmp_path, "p_MOTION.txt")
    for idx in (7, 8, 12, 13):  # 9, 10 and 11 never arrived
        w.write_muse_motion(T0, 1, idx, AT_REST)
    w.close()
    gap = [ln for ln in open(str(tmp_path / "p_MOTIONRUNS.txt")).read().splitlines() if "counter-gap" in ln]
    rows = [ln for ln in gap if not ln.startswith("#")]
    assert len(rows) == 1, gap
    f = rows[0].split(";")
    assert f[1:5] == ["musemotion", "8", "12", "3"]  # from 8 to 12: three absent records
    # And the sample file holds exactly the four samples that ARRIVED — no zero row stands in.
    assert len(open(str(tmp_path / "p_MOTION.txt")).read().splitlines()) == 5


def test_a_RESTING_stream_writes_no_gap_row_and_the_final_line_says_it_LOOKED(tmp_path):
    """CONTROL. An empty gap file and one that never ran are the same bytes without the final line."""
    w = _writer(tmp_path, "c_MOTION.txt")
    for idx in (7, 8, 9):
        w.write_muse_motion(T0, 1, idx, AT_REST)
    w.close()
    text = open(str(tmp_path / "c_MOTIONRUNS.txt")).read()
    assert "# final rule=counter-gap examined=2 rows=0 unexamined=1 errors=0" in text


def test_a_sample_of_EXACTLY_three_fields_is_still_a_READING(tmp_path):
    """The boundary of "could not look". Three fields are the whole accelerometer triple, so a sample
    carrying exactly three is measurable — and a function that answered `None` there would turn a real
    reading into an absence (the §∅ error in the other direction)."""
    assert M.accel_norm_g((16384, 0, 0)) == 1.0
    assert M.accel_reads_as_gravity((16384, 0, 0)) is True
    assert len((16384, 0, 0)) == M.MOTION_ACCEL_FIELDS
    assert M.accel_norm_g((16384, 0)) is None, "two fields are one short: no reading"


def test_the_GRAVITY_NOTE_LATCH_starts_closed_as_a_BOOLEAN_not_as_an_absence(tmp_path):
    """The latch is a two-state fact about THIS session — the note is written or it is not — so it is
    `False` before the first sample, never `None`. §∅ reserves `None` for a value nobody measured, and
    "no note yet" is measured: the writer knows it has written none."""
    w = _writer(tmp_path, "l_MOTION.txt")
    assert w._gravity_noted is False
    assert w._record_open is False
    w.write_muse_motion(T0, 1, 7, AT_REST)
    assert w._gravity_noted is True
    assert w._record_open is False, "the record stepped the counter, so its latch is closed again"
    w.close()


def test_the_gap_row_carries_the_PHONE_DURATION_the_absent_span_covered(tmp_path):
    """The gap row's duration is what turns "three records absent" into "1.5 s of absent motion", and
    it is the only field that says so: the record indices count packets, not time. Every sample in the
    tests above shares one stamp, so a duration of 0.0 read as green there whatever the arithmetic.

    1500.0 is the one value that is right: a factor error reads 0.0015 or 1.5, a dropped operand reads
    blank, and an off-by-one scale reads 1501.5."""
    w = _writer(tmp_path, "d_MOTION.txt")
    w.write_muse_motion(T0, 1, 7, AT_REST)
    w.write_muse_motion(T0 + _dt.timedelta(milliseconds=1500), 2, 12, AT_REST)
    w.close()
    rows = [
        ln
        for ln in open(str(tmp_path / "d_MOTIONRUNS.txt")).read().splitlines()
        if "counter-gap" in ln and not ln.startswith("#")
    ]
    assert len(rows) == 1, rows
    f = rows[0].split(";")
    assert f[2:5] == ["7", "12", "4"], f
    assert f[5] == "1500.0", f"the absent span lasted 1.5 s of phone time, not {f[5]!r}"


class _RefusingFH:
    """A handle that refuses every row, the way a full disk does. `_health.put` catches it, counts the
    row lost and answers False — the fact both annotations below have to read."""

    def write(self, _text):
        raise OSError("no space left on device")

    def flush(self):
        pass

    def close(self):
        pass


def test_a_sample_the_disk_REFUSED_is_annotated_by_NEITHER_sidecar(tmp_path):
    """`_row` threw away its write result, so a sample the disk refused still took a record-index step
    and could carry the one-shot gravity note. BOTH annotations describe a row of the FILE: the note
    says `scope=first-sample`, and a gravity reading of a row that is in no file can never be checked
    against the sample it claims to measure. The step is not taken either, so the first row that lands
    reads as the start of the chain — which, in the file, is exactly what it is."""
    w = _writer(tmp_path, "ref_MOTION.txt")
    real, w._fh = w._fh, _RefusingFH()
    w.write_muse_motion(T0, 1, 7, AT_REST)  # refused: in no file, so it measures nothing
    w._fh = real
    w.write_muse_motion(T0 + _dt.timedelta(seconds=1), 2, 9, (0, 0, 0, 0, 0, 0))
    w.close()

    assert (w.rows, w.rows_lost) == (1, 1)
    body = open(str(tmp_path / "ref_MOTIONRUNS.txt")).read()
    notes = [ln for ln in body.splitlines() if "motion-gravity" in ln]
    assert len(notes) == 1, notes
    assert "norm_g=0.0000" in notes[0] and "within_tol=0" in notes[0], "the note names a row nobody has"
    assert "examined=0 rows=0 unexamined=1" in body, body


def _record(w, at, index, n=M.MOTION_SAMPLES):
    for k in range(n):
        w.write_muse_motion(at, 1, index, AT_REST, first=k == 0)


def _runs(tmp_path, name):
    lines = open(str(tmp_path / name)).read().splitlines()
    rows = [ln.split(";") for ln in lines if not ln.startswith("#")][1:]
    return rows, next(ln for ln in lines if ln.startswith("# final"))


def test_the_samples_of_ONE_record_are_one_step_and_never_a_repeat(tmp_path):
    """Three samples share the index of their record. A step per sample wrote a false `counter-repeat`
    row for two of each three (board #18902: 370 168 rows in one session, all of them false)."""
    w = _writer(tmp_path, "rec_MOTION.txt")
    for i in range(100):
        _record(w, T0 + _dt.timedelta(milliseconds=58 * i), i)
    w.close()
    rows, final = _runs(tmp_path, "rec_MOTIONRUNS.txt")
    assert rows == [] and "examined=99 rows=0 unexamined=1 errors=0" in final


def test_a_TRUE_repeat_and_a_true_gap_between_records_are_still_written(tmp_path):
    w = _writer(tmp_path, "tru_MOTION.txt")
    for i, index in enumerate((7, 7, 10)):
        _record(w, T0 + _dt.timedelta(seconds=i), index)
    w.close()
    rows, final = _runs(tmp_path, "tru_MOTIONRUNS.txt")
    # value = previous counter, first_index = this counter, n_samples = absent records, dur_ms = the step
    assert [r[2:6] + [r[7]] for r in rows] == [
        ["7", "7", "0", "1000.0", "counter-repeat"],
        ["7", "10", "2", "1000.0", "counter-gap"],
    ]
    assert "examined=2 rows=2 unexamined=1" in final


def test_a_record_steps_at_its_first_sample_that_LANDS(tmp_path, monkeypatch):
    """The disk refuses the first sample of the second record and takes the other two. The record is in
    the file, so the next record steps from it and reads no gap."""
    w = _writer(tmp_path, "part_MOTION.txt")
    _record(w, T0, 7)
    real, calls = w._row, []

    def refuse_first(line, phone):
        calls.append(line)
        return real(line, phone) if len(calls) != 1 else False

    monkeypatch.setattr(w, "_row", refuse_first)
    _record(w, T0 + _dt.timedelta(seconds=1), 8)
    _record(w, T0 + _dt.timedelta(seconds=2), 9)
    w.close()
    rows, final = _runs(tmp_path, "part_MOTIONRUNS.txt")
    assert rows == [] and "examined=2 rows=0 unexamined=1" in final


def test_the_record_latch_starts_closed_as_a_BOOLEAN(tmp_path):
    w = _writer(tmp_path, "latch_MOTION.txt")
    assert w._record_open is False, "no record has begun, and the writer knows it"
    w.close()
