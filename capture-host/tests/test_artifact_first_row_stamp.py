# tepna-capture — tests/test_artifact_first_row_stamp.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`StreamWriter.first_row_ms` — the stamp that DATES an artifact, and the start it is not.

Residue `2026-10-26-the-acquisition-envelope-dates-an-artifact-by-the-session-start`: the live Polar
acquisition envelope carried the SESSION start as the artifact's `start_time_ms`, so the sidecar a
reader turns to when it distrusts a filename stamp repeated the error it exists to correct. Measured
over the host-written corpus on 2026-10-25: of 478 names with a parseable first row, 4 disagreed with
their own first row by over 5 minutes and the worst by 18.71 h.

The three properties under test, each as a planted control rather than an incidental assertion:

  · a LANDED row sets the stamp, a lost one does not — a row that never reached the disk is not an
    arrival, and dating a file by it would name a time the file holds no sample for.
  · the FIRST landed row sets it once and no later row moves it.
  · an absent stamp stays `None` (§∅). A header-only file has no start, and the session start is a
    different quantity that travels under its own name.
"""

import calendar
import datetime as dt
import errno
import os

import acq_evidence_polar as polar
import writers

_SESSION = dt.datetime(2026, 10, 21, 3, 15, 0)
_FIRST = dt.datetime(2026, 10, 21, 3, 22, 0, 456000)  # 7 min later, and NOT on a second boundary
_LATER = dt.datetime(2026, 10, 21, 4, 1, 2, 7000)


def _ms(when):
    """The floating wall-clock ms the Clock Contract §1 asks for, spelled out rather than imported:
    an expectation computed by the function under test cannot disagree with it."""
    return calendar.timegm(when.timetuple()) * 1000.0 + when.microsecond / 1000.0


# One real row per stream key, with that key's own signature. `rr` is absent on purpose: no caller
# writes it directly — it is the sibling file the `hr` writer derives, and it owns no envelope.
_ROW_BY_STREAM = {
    "ecg": lambda w, t: w.write_ecg(t, 1_000_000_000, 0.0, 120),
    "acc": lambda w, t: w.write_acc(t, 1_000_000_000, 0.0, 1, 2, 3),
    "accraw": lambda w, t: w.write_acc(t, None, 0.0, 1, 2, 3),
    "pletha": lambda w, t: w.write_pletha(t, None, 4096, 0),
    "ppg2w": lambda w, t: w.write_ppg2w(t, None, 7, 8, 9),
    "ppg": lambda w, t: w.write_ppg(t, 1_000_000_000, 0.0, [11, 12, 13], 4),
    "ppg1": lambda w, t: w.write_ppg(t, 1_000_000_000, 0.0, [11], 0),
    "gyro": lambda w, t: w.write_gyro(t, 1_000_000_000, 0.0, 0.5, 0.25, 0.125),
    "mag": lambda w, t: w.write_mag(t, 1_000_000_000, 0.0, 0.5, 0.25, 0.125),
    "ppi": lambda w, t: w.write_ppi(t, 1_000_000_000, 61, 980, 3, 0),
    "hr": lambda w, t: w.write_hr(t, 1_000_000_000, 61, [980, 1002]),
    "muse": lambda w, t: w.write_muse(t, 1_000_000_000, 7, b"\x01\x02"),
    "musemotion": lambda w, t: w.write_muse_motion(t, 1_000_000_000, 7, (16384, 0, 0, 1, 2, 3)),
}


def _writer(tmp_path, stream="ecg"):
    return writers.StreamWriter(str(tmp_path / f"X_{stream}.txt"), stream, fsync=False)


class _WriteFailingFH:
    """A handle whose `write` raises the way ENOSPC does — the buffered write, before any flush."""

    def __init__(self):
        self.failing, self.written = True, []

    def write(self, text):
        if self.failing:
            raise OSError(errno.ENOSPC, os.strerror(errno.ENOSPC))
        self.written.append(text)

    def flush(self):
        pass

    def fileno(self):
        return 0

    def close(self):
        pass


# ── the field itself ───────────────────────────────────────────────────────────


def test_a_header_only_file_has_NO_start(tmp_path):
    """§∅: the file holds no sample, so no stamp describes it. `0`, the session start or the open time
    would each read as a measurement, and a consumer cannot tell a substituted start from a real one."""
    wr = _writer(tmp_path)
    try:
        assert wr.first_row_ms is None
        assert wr.rows == 0
    finally:
        wr.close()


def test_the_first_landed_row_dates_the_file_and_no_later_row_moves_it(tmp_path):
    """Both halves in one test because the second is the control for the first: a stamp that tracked
    the LATEST row would satisfy the first assertion and still be the wrong quantity."""
    wr = _writer(tmp_path)
    try:
        _ROW_BY_STREAM["ecg"](wr, _FIRST)
        assert wr.first_row_ms == _ms(_FIRST)
        _ROW_BY_STREAM["ecg"](wr, _LATER)
        assert wr.rows == 2
        assert wr.first_row_ms == _ms(_FIRST), "the FIRST row dates the file, not the most recent one"
    finally:
        wr.close()


def test_the_sub_second_part_of_the_arrival_SURVIVES(tmp_path):
    """`timetuple` drops the microseconds, so a stamp built from it alone is second-resolution while
    the row beside it in the file carries milliseconds. The fractional part is the whole assertion."""
    wr = _writer(tmp_path)
    try:
        _ROW_BY_STREAM["ecg"](wr, _FIRST)
        assert wr.first_row_ms % 1000.0 == 456.0
    finally:
        wr.close()


def test_A_LOST_ROW_IS_NOT_AN_ARRIVAL(tmp_path):
    """🔴 The row the writer could not persist leaves no sample in the file, so it cannot date it. The
    file is dated by the first row that actually reached the disk — here the one after recovery."""
    wr = _writer(tmp_path)
    try:
        fh = _WriteFailingFH()
        wr._fh = fh
        _ROW_BY_STREAM["ecg"](wr, _FIRST)
        assert wr.rows == 0 and wr.rows_lost >= 1
        assert wr.first_row_ms is None, "a row that never landed must not date the artifact"
        fh.failing = False
        _ROW_BY_STREAM["ecg"](wr, _LATER)
        assert wr.rows == 1
        assert wr.first_row_ms == _ms(_LATER)
    finally:
        wr._fh = fh
        fh.failing = False
        wr.close()


def test_EVERY_stream_key_records_its_arrival(tmp_path):
    """A new stream must not be able to forget. The stamp rides the single row sink every write path
    goes through, and this walks the writer's own `HEADERS` table so a key added without a row call
    here fails rather than passing silently."""
    assert set(_ROW_BY_STREAM) | {"rr"} == set(writers.StreamWriter.HEADERS), (
        "a stream key gained or lost a writer — add it to _ROW_BY_STREAM, or say why it has no row call"
    )
    for stream, write in sorted(_ROW_BY_STREAM.items()):
        wr = _writer(tmp_path, stream)
        try:
            assert wr.first_row_ms is None, stream
            write(wr, _FIRST)
            assert wr.first_row_ms == _ms(_FIRST), stream
        finally:
            wr.close()


# ── what the row hands the sidecars ───────────────────────────────────────────


class _FeedSpy:
    """Records the arguments a sidecar was fed, and does nothing else.

    A spy rather than the real sidecar, because the property under test is the ARGUMENT the writer
    hands over and a real sidecar can swallow a wrong one. `_RunSidecar` accumulates run state and
    writes at close, `_SeamSidecar` emits only once a seam opens, so a host stamp replaced by `None`
    can leave both files byte-identical. The observation belongs where the call is made.

    `path`, `opened` and `close` exist so `StreamWriter.close` still runs over a spied writer: it
    reads the run sidecar's path, asks the seam sidecar whether it opened, and closes both.
    """

    def __init__(self, path):
        self.path, self.opened, self.calls = path, False, []

    def feed(self, *args):
        self.calls.append(args)

    def count_step(self, *args):  # the counter-gap rule (`muse`) takes a packet step, not a sample
        self.calls.append(("count_step", *args))

    def note(self, _text):  # an out-of-band MEASUREMENT (`musemotion`): recorded as made, not by text
        self.calls.append(("note",))

    def close(self):
        pass


def _expected_feeds(t):
    """What each stream's row hands its two sidecars, written out rather than read back from the call.

    `runs` is `None` where the stream has no run sidecar at all — `RUN_MIN_BY_STREAM` decides that, and
    §∅ keeps "there is no sidecar" apart from "the sidecar was fed nothing". Every writer owns a seam
    sidecar and every row call feeds it, so no `seams` list here is empty. A `None` device stamp is the
    second of those two cases: the sidecar hears the sample and opens no file.
    The values repeat `_ROW_BY_STREAM`'s arguments deliberately. An expectation derived from the call
    under test cannot disagree with it.
    """
    ns = 1_000_000_000
    return {
        "ecg": {"seams": [(t, ns)], "runs": [("ecg [uV]", 120, t)]},
        "acc": {"seams": [(t, ns)], "runs": [("X [mg]", 1, t), ("Y [mg]", 2, t), ("Z [mg]", 3, t)]},
        "accraw": {"seams": [(t, None)], "runs": [("X [raw]", 1, t), ("Y [raw]", 2, t), ("Z [raw]", 3, t)]},
        "pletha": {"seams": [(t, None)], "runs": [("sample", 4096, t)]},
        "ppg2w": {"seams": [(t, None)], "runs": [("channel 0", 7, t), ("channel 1", 8, t)]},
        "ppg": {
            "seams": [(t, ns)],
            "runs": [("channel 0", 11, t), ("channel 1", 12, t), ("channel 2", 13, t)],
        },
        "ppg1": {"seams": [(t, ns)], "runs": [("channel 0", 11, t)]},
        "gyro": {"seams": [(t, ns)], "runs": None},
        "mag": {"seams": [(t, ns)], "runs": None},
        "ppi": {"seams": [(t, ns)], "runs": None},
        "hr": {"seams": [(t, ns)], "runs": None},
        # The first frame has no previous counter and no previous stamp, so its step judges nothing.
        "muse": {"seams": [(t, ns)], "runs": [("count_step", t, None, 7, None)]},
        # The motion stream steps on the RECORD INDEX, and its first sample also writes the gravity
        # note — one `count_step` that judges nothing, then the reading, in that order.
        "musemotion": {
            "seams": [(t, ns)],
            "runs": [("count_step", t, None, 7, None), ("note",)],
        },
    }


def _spied(tmp_path, stream, want):
    """A writer whose sidecars are spies, with the run sidecar's PRESENCE asserted before it is
    replaced. Replacing a `None` run sidecar with a spy would test a path the shipped code never
    takes for that stream, so the table's `None` is checked rather than worked around."""
    wr = _writer(tmp_path, stream)
    if want["runs"] is None:
        assert wr._runs is None, f"{stream}: no run sidecar is expected here"
    else:
        assert wr._runs is not None, f"{stream}: a run sidecar is expected here"
        wr._runs = _FeedSpy(str(tmp_path / f"X_{stream}.RUNS.txt"))
    wr._seams = _FeedSpy(str(tmp_path / f"X_{stream}.SEAMS.txt"))
    return wr


def test_EVERY_stream_hands_its_sidecars_THE_HOST_STAMP_AND_THE_SAMPLE(tmp_path):
    """🔴 The two clocks and the sample value reach the sidecars as ARGUMENTS, and nothing downstream
    can recover one that arrived as `None`. A seam sidecar fed a null host stamp judges the interval
    on one clock, and a run sidecar fed a null sample counts a run of absence the stream never had —
    §∅ in the direction this repo has shipped before. Both are invisible in the written files, so the
    call site is the only place the argument can be observed.

    The table walks `_ROW_BY_STREAM`, so a stream added without an expectation here fails rather than
    passing over a population this test never looked at."""
    want_all = _expected_feeds(_FIRST)
    assert set(want_all) == set(_ROW_BY_STREAM), (
        "a stream gained or lost a row call — give it an expectation in _expected_feeds"
    )
    for stream, want in sorted(want_all.items()):
        wr = _spied(tmp_path, stream, want)
        try:
            _ROW_BY_STREAM[stream](wr, _FIRST)
            assert wr._seams.calls == want["seams"], f"{stream}: seam feed"
            if want["runs"] is not None:
                assert wr._runs.calls == want["runs"], f"{stream}: run feed"
        finally:
            wr.close()


def test_a_FOUR_column_optical_row_feeds_ONLY_the_three_channels_the_file_holds(tmp_path):
    """The run sidecar must follow the column count the row above it wrote, or it names a channel the
    file has no column for. `write_ppg` writes `channel 0..2` plus ambient, so a fourth column is
    dropped by the row and must be dropped by the feed as well. The one-column arm is the control:
    the same code must feed exactly one channel when the device streams one reflectance path."""
    want = _expected_feeds(_FIRST)["ppg"]
    wr = _spied(tmp_path, "ppg", want)
    try:
        wr.write_ppg(_FIRST, 1_000_000_000, 0.0, [11, 12, 13, 14], 4)
        assert [c[0] for c in wr._runs.calls] == ["channel 0", "channel 1", "channel 2"]
        assert [c[1] for c in wr._runs.calls] == [11, 12, 13], "a dropped column is not a sample"
    finally:
        wr.close()
    want1 = _expected_feeds(_FIRST)["ppg1"]
    wr1 = _spied(tmp_path, "ppg1", want1)
    try:
        wr1.write_ppg(_FIRST, 1_000_000_000, 0.0, [11], 0)
        assert wr1._runs.calls == want1["runs"], "one optical column feeds one channel"
    finally:
        wr1.close()


# The two optical streams the ring delivers WITHOUT a device clock, which is why their `sensor_ns`
# parameter is `int | None`. Both production call sites pass `None` (cmd 0x03 and cmd 0x05 publish no
# device clock), so the table above feeds `None` and CANNOT see a writer that drops a clock it was
# handed. The parameter exists so a later opcode carrying one can use it.
_CLOCKLESS_BY_DESIGN = {
    "pletha": lambda w, t, ns: w.write_pletha(t, ns, 4096, 0),
    "ppg2w": lambda w, t, ns: w.write_ppg2w(t, ns, 7, 8, 9),
}


def test_a_CLOCKLESS_stream_handed_a_device_clock_still_passes_it_to_the_seam(tmp_path):
    """The seam sidecar's whole job is to judge an interval against the device clock, so a writer that
    accepts one and drops it is the defect this leg looks for. An expectation built only from today's
    callers cannot see it: both pass `None`, and a mutant nulling the argument is then invisible.

    This is the one case where the reachable input is narrower than the signature. The narrow input is
    not the contract — the parameter is typed `int | None`, and the sibling tests in
    `test_run_sidecar.py` already pass `0` through the same door."""
    ns = 1_234_000_000
    for stream, write in sorted(_CLOCKLESS_BY_DESIGN.items()):
        want = _expected_feeds(_FIRST)[stream]
        wr = _spied(tmp_path, stream, want)
        try:
            write(wr, _FIRST, ns)
            assert wr._seams.calls == [(_FIRST, ns)], f"{stream}: the seam gets the clock it was handed"
        finally:
            wr.close()


# ── the envelope that reads it ─────────────────────────────────────────────────


def _env(**kw):
    base = dict(
        device_id="H10-01",
        session_id="20261021031500",
        stream="ecg",
        artifact_path="/n/Polar_H10_H10-01_20261021031500_ECG.txt",
        artifact_rows=1,
        start_time_ms=_ms(_FIRST),
        instance_start_time_ms=_ms(_SESSION),
    )
    base.update(kw)
    return polar.assemble_live(**base)


def test_the_two_starts_are_INDEPENDENT_fields(tmp_path):
    """The defect was one parameter serving both, so the control is two values that cannot be each
    other: the artifact start is the first row and the instance start is 7 minutes earlier."""
    ev = _env()
    assert ev.start_time_ms == _ms(_FIRST)
    assert ev.provenance["instance_start_time_ms"] == _ms(_SESSION)
    assert ev.start_time_ms - ev.provenance["instance_start_time_ms"] == 7 * 60 * 1000.0 + 456.0


def test_an_undated_artifact_reports_no_start_while_the_session_start_SURVIVES(tmp_path):
    """§∅ at the envelope layer: a header-only file gives `first_row_ms=None`, and the absence must
    reach the sidecar as `null`. The instance start is still known and still travels — nulling the
    artifact's start loses nothing a reader had."""
    ev = _env(start_time_ms=None, artifact_rows=0)
    assert ev.start_time_ms is None
    assert ev.provenance["instance_start_time_ms"] == _ms(_SESSION)


def test_an_absent_session_start_does_not_borrow_the_artifact_start(tmp_path):
    """The mirror leg: neither field may stand in for the other, in either direction."""
    ev = _env(instance_start_time_ms=None)
    assert ev.provenance["instance_start_time_ms"] is None
    assert ev.start_time_ms == _ms(_FIRST)


def test_the_capture_seam_passes_the_WRITER_S_stamp(tmp_path):
    """A source scan over the production call, and weaker than the execution witness in
    `test_acq_evidence_polar.py` — say so rather than let it read as one. What it pins is that the
    session-start expression cannot come back as the ARTIFACT's start: the two keywords are named."""
    import inspect

    import capture

    src = inspect.getsource(capture._emit_polar_live_evidence)
    assert "start_time_ms=wr.first_row_ms," in src
    assert "instance_start_time_ms=calendar.timegm(started.timetuple()) * 1000.0," in src
    # ANCHORED ON THE LINE START: the session-start expression is still there under the instance
    # keyword, and an unanchored `in` reads `instance_start_time_ms=…` as the defect it is looking for.
    assert "\n            start_time_ms=calendar.timegm(" not in src
