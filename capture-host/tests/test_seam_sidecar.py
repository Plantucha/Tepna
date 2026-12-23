# tepna-capture — tests/test_seam_sidecar.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""BLE-TIMEBASE-AT-THE-EDGE §1.4 — clock seams emitted where the clocks arrive.

The cost of not emitting them is measured: with the true F1 magnitude planted into a `_PPG.txt`,
`hostAxis` REFUSES at ±50,000 ppm exactly as designed and `relSec` still spans 2.416e8 s — a 7.66-year
night downstream while the rate guard reads green.
"""

import datetime as dt
import os
import re
import sys
import time


sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import pytest  # noqa: E402
import writers  # noqa: E402
from tests._srcscan import module_source

T0 = dt.datetime(2026, 9, 16, 12, 0, 0)


def _sc(tmp_path, stream="ppg"):
    return writers._SeamSidecar(str(tmp_path / "X_PPG.txt"), stream)


def _rows(sc):
    return [l for l in open(sc.path).read().split("\n") if l and not l.startswith("#")][1:]


def test_a_device_step_IS_a_seam(tmp_path):
    """The failure the sidecar exists for: the device counter jumps, the host does not."""
    sc = _sc(tmp_path)
    for i in range(4):
        sc.feed(T0 + dt.timedelta(milliseconds=8 * i), 1_000_000_000 + 8_000_000 * i)
    sc.feed(T0 + dt.timedelta(milliseconds=32), 1_000_000_000 + 400_000_000_000)
    sc.close()
    assert sc.seams == 1
    assert len(_rows(sc)) == 1


def test_PLANT_a_DROPOUT_is_NOT_a_seam(tmp_path):
    """THE discriminator, and the reason the key is the RESIDUAL rather than either delta alone.

    Across a dropout BOTH clocks advance together — the device kept counting while nothing was
    delivered — so a detector keyed on "the device jumped" fires on every dropout and the file fills
    with the normal behaviour of a BLE link. Across a STEP only the device moves."""
    sc = _sc(tmp_path)
    sc.feed(T0, 1_000_000_000)
    # a 300-SECOND dropout: host and device both advance 300 s, residual ~0
    sc.feed(T0 + dt.timedelta(seconds=300), 1_000_000_000 + 300_000_000_000)
    sc.close()
    assert sc.seams == 0, "a dropout is not a seam — both clocks advanced together"
    assert sc.examined == 1, "and it was EXAMINED, not skipped"


def test_the_bound_matches_the_ECGDex_detector():
    """Parity. If the emitter and the node's detector disagree about what a seam IS, the node's
    cross-check becomes a false-alarm generator rather than a check."""
    js = open(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "..", "ecgdex-dsp.js")).read()
    m = re.search(r"ECG_RESYNC_BOUND_MS\s*=\s*(\d+)", js)
    assert m, "ECGDex's bound not found — parity cannot be asserted against nothing"
    assert writers.SEAM_BOUND_MS == int(m.group(1))


def test_a_stream_with_no_device_clock_records_nothing_and_does_not_crash(tmp_path):
    """§∅: absent is not zero. `sensor_ns=None` means no device clock to disagree with, so there is
    nothing to observe — not a seam count of 0 arrived at by looking."""
    sc = _sc(tmp_path)
    for i in range(5):
        sc.feed(T0 + dt.timedelta(milliseconds=8 * i), None)
    sc.close()
    assert sc.seams == 0 and sc.examined == 0


def test_an_honest_empty_file_SAYS_it_looked(tmp_path):
    """An empty sidecar and one that never ran are the same bytes unless the final line says so —
    the argument that made write_acc feed its run sidecar."""
    sc = _sc(tmp_path)
    for i in range(3):
        sc.feed(T0 + dt.timedelta(milliseconds=8 * i), 1_000_000_000 + 8_000_000 * i)
    sc.close()
    body = open(sc.path).read()
    assert "# final stream=ppg seams=0 examined=2 failures=0" in body
    assert "bound_ms=60000" in body, "the file must carry the bound that produced its rows"


def test_PLANT_every_device_clocked_writer_FEEDS_the_sidecar():
    """The wiring gate. Eight call sites is eight chances to miss one, and a missed one is INVISIBLE —
    that stream simply never reports a seam, which is indistinguishable from a stream that has none.

    Asserted as a NAMED SET, never a count: a count encodes "eight" as the invariant, when the
    question a reader has is WHICH."""
    src = module_source("writers.py").split("\n")  # skips on a mutmut file — see tests/_srcscan.py
    starts = {}
    for i, l in enumerate(src):
        m = re.match(r"    def ([a-z_0-9]+)\(", l)
        if m:
            starts[i] = m.group(1)
    idx = sorted(starts)
    fed = set()
    for k, ln in enumerate(idx):
        end = idx[k + 1] if k + 1 < len(idx) else len(src)
        if "_seams.feed" in "\n".join(src[ln:end]):
            fed.add(starts[ln])
    missing = [n for n in writers.SEAM_FED_WRITERS if n not in fed]
    assert not missing, f"device-clocked writers that do not feed the seam sidecar: {missing}"


def test_the_uncovered_paths_are_uncovered_ON_PURPOSE():
    """`feed()` takes only `phone` — no device clock, so a seam is NOT EXPRESSIBLE there, which is a
    different fact from unmeasured. Pinned so that 'add it everywhere' is a deliberate change."""
    assert "feed" not in writers.SEAM_FED_WRITERS
    src = module_source("writers.py")  # skips on a mutmut file — see tests/_srcscan.py
    # ⚠️ TWO methods are now named `feed` — `_SeamSidecar.feed(self, phone, sensor_ns)` and
    # `_RunSidecar.feed(self, channel, value, phone)`. A bare `def feed(` search finds whichever comes
    # first in the file and would assert about the wrong one; this test failed exactly that way on its
    # first run. Anchor on the RUN sidecar's class, which is the one §1.4 does not cover.
    cls = src.index("class _RunSidecar:")
    m = re.search(r"    def feed\(self[^)]*\)", src[cls:])
    assert m, "_RunSidecar.feed not found"
    assert "sensor_ns" not in m.group(0), "if _RunSidecar.feed gained a device clock, revisit this"


def test_a_sidecar_that_cannot_OPEN_does_not_stop_the_recording(tmp_path, monkeypatch, caplog):
    """The annotation is subordinate to the stream. A read-only volume must cost the seam record, not
    the night — and `_ensure` must not retry per sample on the notification path.

    The open is the one failure with no file of its own to record it, so the log is its only channel.
    Until 2026-11-08 it had none, and a stream whose sidecar never opened looked exactly like a stream
    that carried no device clock."""
    sc = _sc(tmp_path)

    def boom(*_a, **_k):
        raise OSError("read-only file system")

    monkeypatch.setattr(writers, "open", boom, raising=False)
    import builtins

    monkeypatch.setattr(builtins, "open", boom)
    with caplog.at_level("WARNING"):
        for i in range(3):
            sc.feed(T0 + dt.timedelta(milliseconds=8 * i), 1_000_000_000 + 8_000_000 * i)
    assert sc.seams == 0
    assert sc._opened is True, "it tried once and must not retry every sample on the notify path"
    said = [r.getMessage() for r in caplog.records if "could not open" in r.getMessage()]
    assert len(said) == 1, said  # once, for the same reason the open is attempted once
    assert sc.path in said[0] and "OSError" in said[0], said[0]


def test_a_broken_clock_value_does_not_reach_the_capture_path(tmp_path, monkeypatch, caplog):
    """`phone` comes from the device path and is not guaranteed well-formed. Whatever it is, the stream
    row was already written by the caller — an annotation cannot be allowed to undo that."""
    sc = _sc(tmp_path)
    sc.feed(T0, 1_000_000_000)

    class Bad:
        """Whatever the producer reads off `phone`, this object refuses it.

        Deliberately keyed to NO single method: `_phone_ms` reads `timetuple` and `microsecond`, and
        `_phone_ts` reads `isoformat`. A stub that broke only `timestamp()` stopped exercising the
        failure path on 2026-12-04, when the host half moved onto the floating axis, and this test
        went green over a sample that never raised."""

        def __getattr__(self, name):
            raise ValueError("not a clock")

    with caplog.at_level("WARNING"):
        sc.feed(Bad(), 1_000_000_000 + 8_000_000)  # must not raise
    sc.close()
    assert sc.seams == 0
    assert sc.failures == 1, "the sample went unexamined, so the seam count is a floor"
    said = [r.getMessage() for r in caplog.records if "write failed" in r.getMessage()]
    # The box runs several sidecars at once, so a line that names no file names no sidecar.
    assert len(said) == 1 and "ValueError" in said[0] and sc.path in said[0], said


def test_a_failing_CLOSE_cannot_fail_a_night(tmp_path, monkeypatch, caplog):
    """Last resort: the final line could not be written. The recording is already complete by then."""
    sc = _sc(tmp_path)
    sc.feed(T0, 1_000_000_000)
    sc.feed(T0 + dt.timedelta(milliseconds=8), 1_000_000_000 + 8_000_000)

    class BadFH:
        def write(self, *_a):
            raise OSError("disk went away")

        def close(self):
            raise OSError("and so did the handle")

    sc._fh = BadFH()
    with caplog.at_level("WARNING"):
        sc.close()  # must not raise
    assert sc._fh is None, "the handle is released even when closing it failed"
    said = [r.getMessage() for r in caplog.records if "close failed" in r.getMessage()]
    assert len(said) == 1 and sc.path in said[0], said
    assert "OSError" in said[0], said[0]  # the cause, not just the fact


# ── THE RECONNECT BOUNDARY IS EXAMINED (2026-09-22) ─────────────────────────────────────────────
# The real geometry: smoketest 2026-09-21, H10 ECG. Session 1's last row and session 2's first row,
# verbatim from the file — device clock +243,739,222,431 ms over a host step of 84,638 ms.
_S1_LAST_NS, _S1_LAST_PHONE = 599616098054140718, dt.datetime(2026, 9, 21, 21, 20, 35, 988000)
_S2_FIRST_NS, _S2_FIRST_PHONE = 843355320485590198, dt.datetime(2026, 9, 21, 21, 22, 0, 626000)


def _session1(tmp_path):
    import writers

    p = str(tmp_path / "Polar_H10_x_20260921211843_ECG.txt")
    w1 = writers.StreamWriter(p, "ecg", fsync=False)
    for i in range(3):
        w1.write_ecg(
            _S1_LAST_PHONE - dt.timedelta(milliseconds=8 * (2 - i)), _S1_LAST_NS - 7_690_000 * (2 - i), 0.0, -20333
        )
    w1.close()
    return p


def test_PLANT_a_resumed_writer_examines_the_reconnect_boundary(tmp_path):
    """The unfixed code printed `seams=0 examined=0` for session 2's first interval — the seam."""
    import writers

    p = _session1(tmp_path)
    w2 = writers.StreamWriter(p, "ecg", fsync=False)  # resumes: same path, non-empty
    assert w2.resumed
    w2.write_ecg(_S2_FIRST_PHONE, _S2_FIRST_NS, 0.0, -273)  # the boundary sample
    w2.close()
    body = open(p[:-4] + "SEAMS.txt").read()
    rows = [x for x in body.splitlines() if x and not x.startswith("#") and not x.startswith("phone_ts")]
    assert len(rows) == 1, body
    dev_step_ms = float(rows[0].split(";")[2])
    assert abs(dev_step_ms - 243_739_222_431.0) < 1.0, rows[0]
    assert "# final stream=ecg seams=0 examined=2" in body  # session 1: two intervals, no seam
    assert "# final stream=ecg seams=1 examined=1" in body  # session 2: THE boundary, counted


def test_CONTROL_the_unseeded_sidecar_is_blind_to_the_same_boundary(tmp_path):
    """Fixed and unfixed must print DIFFERENT bytes on the same two samples, or the plant proves
    nothing: an unseeded instance stores the first sample and judges no interval."""
    import writers

    sc = writers._SeamSidecar(str(tmp_path / "X_ECG.txt"), "ecg")  # no seed
    sc.feed(_S2_FIRST_PHONE, _S2_FIRST_NS)
    sc.close()
    assert sc.seams == 0 and sc.examined == 0


def test_a_resumed_writer_across_a_DROPOUT_examines_the_boundary_and_finds_no_seam(tmp_path):
    import writers

    p = _session1(tmp_path)
    w2 = writers.StreamWriter(p, "ecg", fsync=False)
    gap = dt.timedelta(seconds=84.638)  # both clocks advance TOGETHER
    w2.write_ecg(_S1_LAST_PHONE + gap, _S1_LAST_NS + 84_638_000_000, 0.0, -273)
    w2.close()
    body = open(p[:-4] + "SEAMS.txt").read()
    assert "# final stream=ecg seams=0 examined=1" in body, body  # examined, not skipped; not a seam


def test_the_seed_keeps_at_rel_on_the_files_own_axis_for_ecg(tmp_path):
    import writers

    p = _session1(tmp_path)
    w2 = writers.StreamWriter(p, "ecg", fsync=False)
    assert w2._seams._first_ns == _S1_LAST_NS - 7_690_000 * 2  # the FILE's first sample, not the seed
    w2.close()


def test_last_row_clocks_hands_over_NOTHING_rather_than_a_fabricated_clock(tmp_path):
    """§∅ at the seed: absence is None, never 0. Every refusing branch, one case each."""
    import writers

    f = tmp_path / "s.txt"
    assert writers._last_row_clocks(str(tmp_path / "absent.txt")) is None  # no file
    f.write_text("")
    assert writers._last_row_clocks(str(f)) is None  # empty
    f.write_text("# comment\nPhone timestamp;sensor timestamp [ns];x\n")
    assert writers._last_row_clocks(str(f)) is None  # header only
    f.write_text("Phone timestamp;a;b\n2026-09-21T21:20:35.988;;1\n")
    assert writers._last_row_clocks(str(f)) is None  # _ns_col(None) → ''
    f.write_text("Phone timestamp;a;b\nnot-a-timestamp;599616098054140718;1\n")
    assert writers._last_row_clocks(str(f)) is None  # bad phone ts
    f.write_text("Phone timestamp;a;b\n2026-09-21T21:20:35.988;599616098054140718;1\n")
    ns, ms = writers._last_row_clocks(str(f))
    assert ns == 599616098054140718
    # The seed hands over the host half on the axis the ROWS use, so the expectation reads the one
    # producer rather than a second expression (Clock Contract §1; residue
    # `2026-12-02-a-session-opened-in-the-repeated-hour-reads-its-stamps-at-fold-0`).
    assert abs(ms - writers._phone_ms(dt.datetime(2026, 9, 21, 21, 20, 35, 988000))) < 0.001


def test_the_seed_reads_the_row_BEFORE_a_torn_tail_on_the_untruncated_file(tmp_path):
    """Shrike 1076 and 1082. The capture runner reads the seed before the writer cuts the tear, so
    the reader itself skips the bytes after the last newline. A file that is one torn write seeds
    nothing."""
    f = tmp_path / "s.txt"
    f.write_text(_HEADER + "\n" + _seed_row() + "\n" + "2026-09-21T21:20:36.0;5")
    assert _seed_is(writers._last_row_clocks(str(f)))
    f.write_text(_HEADER + "\n" + _seed_row() + "\n" + _seed_row(ns=7))  # complete columns, no newline
    assert _seed_is(writers._last_row_clocks(str(f)))
    f.write_text(_seed_row())
    assert writers._last_row_clocks(str(f)) is None


def test_a_torn_last_row_is_skipped_for_the_seed_too(tmp_path):
    """A resumed writer truncates a torn tail before appending; the seed must read the last COMPLETE
    row (the one before the tear), matching the truncated file the writer goes on to append to."""
    import writers

    p = _session1(tmp_path)
    with open(p, "a") as fh:
        fh.write("2026-09-21T21:20:36.0")  # torn: no newline, no clock
    w2 = writers.StreamWriter(p, "ecg", fsync=False)
    assert w2._seams._prev_ns == _S1_LAST_NS
    w2.close()


# ── RESUME IS THE SIDECAR'S OWN PROPERTY, NOT THE PARENT'S (2026-09-23) ─────────────────────────
# Wren, on the box: last night's H10 `ECGSEAMS.txt` carried NO header while the Verity's did. The
# sidecar INHERITED `resumed` from its parent StreamWriter — the only resumable writer here that did
# — and #2902 made it open LAZILY, so "the parent is resuming a file-set" stopped implying "my own
# file exists with a header". On that path it opened "a" on a path that did not exist and skipped the
# header by design, leaving a sidecar that never says what it is.
def test_PLANT_a_resumed_PARENT_with_no_sidecar_file_still_writes_the_header(tmp_path):
    import writers

    p = str(tmp_path / "Polar_H10_x_20260922223818_ECG.txt")
    w1 = writers.StreamWriter(p, "ecg", fsync=False)
    w1.write_ecg(dt.datetime(2026, 9, 22, 22, 38, 18), 1_000_000_000, 0.0, -20000)
    w1.close()
    seams = p[:-4] + "SEAMS.txt"
    os.remove(seams)  # the observed state: parent resumable, sidecar absent

    w2 = writers.StreamWriter(p, "ecg", fsync=False)
    assert w2.resumed, "the PARENT is resuming — that is the whole setup"
    w2.write_ecg(dt.datetime(2026, 9, 22, 22, 38, 26), 1_008_000_000, 0.0, -20001)
    w2.close()

    body = open(seams).read()
    assert body.startswith("# stream=ecg rule=clock-seam"), f"a sidecar that cannot say what it is: {body!r}"
    assert "phone_ts;idx;device_step_ms" in body, body


def test_a_sidecar_resuming_its_OWN_non_empty_file_does_not_re_emit_the_header(tmp_path):
    """The other half: self-detection must still APPEND rather than truncate or duplicate."""
    import writers

    p = str(tmp_path / "X_ECG.txt")
    sc = writers._SeamSidecar(p, "ecg")
    sc.feed(dt.datetime(2026, 9, 22, 22, 0, 0), 1_000_000_000)
    sc.close()
    first = open(p[:-4] + "SEAMS.txt").read()
    assert first.count("rule=clock-seam") == 1

    sc2 = writers._SeamSidecar(p, "ecg")  # same path, now non-empty
    sc2.feed(dt.datetime(2026, 9, 22, 23, 0, 0), 2_000_000_000)
    sc2.close()
    body = open(p[:-4] + "SEAMS.txt").read()
    assert body.count("rule=clock-seam") == 1, "the header must not be re-emitted on resume"
    assert body.startswith(first), "the earlier session's bytes must survive verbatim"
    assert body.count("# final") == 2, "one per session"


def test_PLANT_a_row_write_that_RAISES_leaves_the_count_equal_to_the_rows(tmp_path):
    """residue 2026-09-27-seam-sidecar-rows-and-finals-agree (which withdraws the row that said the
    opposite could happen).

    `feed`'s body sits inside a `try` whose handler deliberately swallows — an annotation must never end
    a recording. The seam count used to be incremented BEFORE the row was written, so a write that raised
    left `seams` one ahead of the rows and the final line claimed a seam the file does not show. Now the
    count follows the row, so the final line's agreement with the rows holds BY CONSTRUCTION.

    The plant is a file handle whose `write` raises exactly once, on the seam row — the shape a full
    disk or a revoked handle produces mid-night.
    """
    sc = _sc(tmp_path)
    for i in range(4):
        sc.feed(T0 + dt.timedelta(milliseconds=8 * i), 1_000_000_000 + 8_000_000 * i)

    real = sc._fh

    class _RaiseOnce:
        def __init__(self):
            self.raised = False

        def write(self, s):
            if not self.raised and ";" in s:  # a data row, not a comment
                self.raised = True
                raise OSError("ENOSPC")
            return real.write(s)

        def __getattr__(self, n):
            return getattr(real, n)

    sc._fh = _RaiseOnce()
    sc.feed(T0 + dt.timedelta(milliseconds=32), 1_000_000_000 + 400_000_000_000)  # the seam
    sc._fh = real
    sc.close()
    assert sc.seams == len(_rows(sc)), (
        "the final line must not claim a seam the file does not carry",
        sc.seams,
        _rows(sc),
    )
    assert sc.seams == 0, "the row never reached the file, so there is nothing to count"
    assert sc.failures == 1, "and the file must say so, or the zero above reads as a measurement"
    body = open(sc.path).read()
    assert f"seams=0 examined={sc.examined} failures=1" in body, body


def test_a_PERSISTENT_write_fault_SPEAKS_ONCE_and_COUNTS_THE_REST(tmp_path, caplog):
    """`feed` runs on the BLE notify path at the stream's own rate, so one log line per failed sample
    would be millions of records over a night — the log flood is itself a box failure. The first
    failure speaks, the rest are counted, and the count reaches the file where a consumer reads it.

    The plant is a handle that always raises ENOSPC, driven by a device clock that steps 100 s on
    every sample, well past the 60 s bound, so every sample reaches the write."""
    sc = _sc(tmp_path)
    for i in range(3):
        sc.feed(T0 + dt.timedelta(milliseconds=8 * i), 1_000_000_000 + 8_000_000 * i)
    real = sc._fh

    class _AlwaysBad:
        def write(self, *_a):
            raise OSError(28, "no space left on device")

        def __getattr__(self, n):
            return getattr(real, n)

    sc._fh = _AlwaysBad()
    with caplog.at_level("WARNING"):
        for i in range(3, 40):
            sc.feed(T0 + dt.timedelta(milliseconds=8 * i), 1_000_000_000 + i * 100_000_000_000)
    sc._fh = real
    sc.close()

    said = [r.getMessage() for r in caplog.records if "write failed" in r.getMessage()]
    assert len(said) == 1, f"37 failed samples must not write 37 log records: {len(said)}"
    assert "ENOSPC" in said[0], said[0]  # the symbolic errno, not a count and not str(exc)
    assert sc.path in said[0], said[0]  # and the file it happened to
    assert sc.failures == 37, sc.failures
    assert sc.seams == 0, "no row reached the file"
    assert "seams=0 examined=39 failures=37" in open(sc.path).read()


def test_the_seam_row_publishes_its_two_DERIVED_columns_exactly(tmp_path):
    """`at_rel_ms` and `host_offset_ms` are computed here and read nowhere else in the writer, so nothing
    but an assertion on their VALUES observes the arithmetic. `at_rel` places the seam on the file's own
    axis (ns since its first sample, in ms); `host_offset_ms` is the host stamp minus the device stamp,
    which is what makes a 946,684,800,000 ms reading legible as the 2000-vs-1970 epoch gap rather than as
    drift. A sign flip or a 1e6 that became a multiply would publish a plausible-looking wrong number."""
    sc = _sc(tmp_path)
    base_ns = 1_000_000_000
    for i in range(4):
        sc.feed(T0 + dt.timedelta(milliseconds=8 * i), base_ns + 8_000_000 * i)
    seam_ns = base_ns + 400_000_000_000
    sc.feed(T0 + dt.timedelta(milliseconds=32), seam_ns)
    sc.close()
    (row,) = _rows(sc)
    cols = row.split(";")
    at_rel, host_off = float(cols[6]), float(cols[5])
    assert at_rel == pytest.approx((seam_ns - base_ns) / 1e6, abs=1e-6), ("ns since the FIRST sample, in ms", at_rel)
    # `host_offset_ms` is host MINUS device, and the host half sits on the floating wall-clock axis
    # the file's own column 0 is parsed on. The expectation calls the producer, never a copy of it.
    expected_off = writers._phone_ms(T0 + dt.timedelta(milliseconds=32)) - seam_ns / 1e6
    assert host_off == pytest.approx(expected_off, abs=1e-3), ("host minus device, in ms", host_off)


def test_a_residual_EXACTLY_at_the_bound_is_not_a_seam(tmp_path):
    """`>`, not `>=`. `SEAM_BOUND_MS` is the largest residual still called jitter, so a residual of
    exactly that is the last one admitted — which side the boundary falls on is a decision, not an
    accident of which comparison got typed."""
    sc = _sc(tmp_path)
    step_ns = 8_000_000
    for i in range(3):
        sc.feed(T0 + dt.timedelta(milliseconds=8 * i), 1_000_000_000 + step_ns * i)
    # device advances by the bound MORE than the host: residual == SEAM_BOUND_MS exactly
    sc.feed(T0 + dt.timedelta(milliseconds=24), 1_000_000_000 + step_ns * 3 + int(writers.SEAM_BOUND_MS * 1e6))
    sc.close()
    assert sc.seams == 0 and _rows(sc) == [], ("exactly at the bound is still jitter", sc.seams)


def test_TWO_seams_in_one_instance_count_as_two(tmp_path):
    """`+= 1`, not `= 1`. With a single seam an assignment and an increment are indistinguishable; the
    final line is a COUNT, and a count that saturates at one under-reports every night with two."""
    sc = _sc(tmp_path)
    ns = 1_000_000_000
    for i in range(3):
        sc.feed(T0 + dt.timedelta(milliseconds=8 * i), ns + 8_000_000 * i)
    sc.feed(T0 + dt.timedelta(milliseconds=24), ns + 400_000_000_000)  # seam 1
    sc.feed(T0 + dt.timedelta(milliseconds=32), ns + 800_000_000_000)  # seam 2
    sc.close()
    assert sc.seams == 2 and len(_rows(sc)) == 2, (sc.seams, _rows(sc))
    assert "seams=2" in open(sc.path).read(), "the final line carries the count it made"


# ── THE DEVICE COLUMN'S PROVENANCE ────────────────────────────────────────────────────────────────
# Row `2026-11-06-the-seam-sidecar-cannot-tell-a-drawn-device-axis-from-a-clock`. Every parameter line
# read `basis=device-minus-host`, for a real oscillator and for a grid the host drew alike, and 36 of
# the 58 seams recorded corpus-wide sit on the drawn one. `basis` keeps stating the arithmetic; the new
# key states what the device column IS.


def test_an_undeclared_axis_reads_unknown_and_never_device_clock(tmp_path):
    """§∅ in the metadata: nobody said is its own answer, not a clock."""
    sc = _sc(tmp_path)
    sc.feed(T0, 1_000_000_000)
    sc.close()
    head = open(sc.path).read().split("\n")[0]
    assert "device_axis=unknown" in head, head
    assert "device_axis=device-clock" not in head, "an absent declaration must never read as a clock"
    assert "basis=device-minus-host" in head, "the arithmetic statement stays true and stays put"


def test_a_declared_drawn_axis_reaches_the_parameter_line(tmp_path):
    """The ring's `ppg1` case: the host draws the device column, so the file says so."""
    sc = writers._SeamSidecar(str(tmp_path / "X_PPG.txt"), "ppg1", device_axis=writers.DEVICE_AXIS_HOST_DRAWN)
    sc.feed(T0, 1_000_000_000)
    sc.close()
    head = open(sc.path).read().split("\n")[0]
    assert "device_axis=host-drawn" in head, head


def test_a_declared_clock_axis_reaches_the_parameter_line(tmp_path):
    """The Polar PMD case: the frame carries its own ns-since-2000 counter."""
    sc = writers._SeamSidecar(str(tmp_path / "X_ECG.txt"), "ecg", device_axis=writers.DEVICE_AXIS_CLOCK)
    sc.feed(T0, 1_000_000_000)
    sc.close()
    assert "device_axis=device-clock" in open(sc.path).read().split("\n")[0]


def test_an_axis_outside_the_named_set_refuses_rather_than_ship_as_metadata(tmp_path):
    """A typo is a programming error, never a third reading of the axis."""
    with pytest.raises(ValueError, match="device_axis="):
        writers._SeamSidecar(str(tmp_path / "X_ECG.txt"), "ecg", device_axis="host_drawn")


def test_the_stream_writer_hands_its_declaration_to_the_sidecar(tmp_path):
    """The production path: one producer declares, and the sidecar it owns writes what it was told."""
    p = str(tmp_path / "X_ECG.txt")
    w = writers.StreamWriter(p, "ecg", fsync=False, device_axis=writers.DEVICE_AXIS_HOST_DRAWN)
    w.write_ecg(T0, 1_000_000_000, 0.0, -20001)
    w.close()
    assert "device_axis=host-drawn" in open(p[:-4] + "SEAMS.txt").read().split("\n")[0]


def test_every_capture_side_stream_writer_declares_what_its_device_column_is():
    """A WIRING GATE OVER THE SYNTAX TREE, not over the text.

    `capture.py` carries a comment naming `StreamWriter(..., "ppg1")`, so a text scan reads a
    construction that is prose. `ast` reads the calls the module actually makes. The population is
    asserted too: a walk that found no construction must not read as a pass (§🧾).
    """
    import ast

    src = module_source("capture.py")
    found = []
    for node in ast.walk(ast.parse(src)):
        if not isinstance(node, ast.Call):
            continue
        fn = node.func
        name = fn.attr if isinstance(fn, ast.Attribute) else getattr(fn, "id", None)
        if name != "StreamWriter":
            continue
        kw = {k.arg for k in node.keywords if k.arg}
        found.append((node.lineno, "device_axis" in kw))
    assert len(found) >= 5, f"the walk examined {len(found)} construction(s), so it proved nothing"
    undeclared = [ln for ln, ok in found if not ok]
    assert not undeclared, f"capture.py builds a StreamWriter with no device_axis at line(s) {undeclared}"


# ── THE FOUR BOUNDARIES THE MUTATION GATE FOUND UNOBSERVED (2026-11-06, #4468) ──────────────────
# `mutate_diff.py --base origin/main` reported 14 survivors across `__init__` and `_ensure`. Ten are
# equivalent and carry a probe in `tools/mutate-equivalence.json`. These four are not: each one
# changes a file on disk, and three of them pin a contract this class's own text already claims.


def test_a_stream_whose_name_is_not_txt_keeps_its_WHOLE_path_as_the_base(tmp_path):
    """`base = path[:-4] if path.endswith(".txt") else path` — the else-arm had no test.

    The ring writes `…_SPO2.csv`, so the non-`.txt` arm is reachable from production. Dropping the
    guard truncates four characters off every name and silently renames the sidecar."""
    sc = writers._SeamSidecar(str(tmp_path / "X_SPO2.csv"), "spo2")
    assert sc.path == str(tmp_path / "X_SPO2.csvSEAMS.txt")
    assert not sc.path.endswith("X_SPO2SEAMS.txt")


def test_a_ZERO_BYTE_sidecar_still_gets_its_header(tmp_path):
    """`getsize(path) > 0`, not `>= 0`. A 0-byte file is the one absence this class keeps honest.

    An existing 0-byte sidecar is not a resume: it carries no header, so appending to it leaves a
    file that never says what it is — the exact box failure the `_ensure` text records."""
    sc = _sc(tmp_path)
    open(sc.path, "w").close()
    assert os.path.getsize(sc.path) == 0
    sc.feed(T0, 1_000_000_000)
    sc.close()
    body = open(sc.path).read()
    assert "rule=clock-seam" in body
    assert "phone_ts;idx;device_step_ms" in body


def test_a_ONE_BYTE_sidecar_resumes_and_keeps_that_byte(tmp_path):
    """The smallest file that holds a whole line is one newline, so the file resumes and keeps it.

    One byte with NO newline is a torn row, and `tests/test_torn_tail.py` pins that such a file starts again."""
    sc = _sc(tmp_path)
    with open(sc.path, "w") as fh:
        fh.write("\n")
    sc.feed(T0, 1_000_000_000)
    sc.close()
    body = open(sc.path).read()
    assert body.startswith("\n")
    assert "rule=clock-seam" not in body


def test_an_open_that_FAILS_reports_failure_and_closes_quietly(tmp_path):
    """`self._fh = None` on OSError, never a falsy handle. `_ensure` returns `self._fh is not None`.

    A sentinel that is not None claims the open succeeded, and then `close` writes its final line
    into a string. A sidecar that cannot open must not stop the recording it annotates."""
    sc = _sc(tmp_path)
    os.mkdir(sc.path)  # open(…, "w") on a directory raises IsADirectoryError, an OSError
    assert sc._ensure() is False
    assert sc._fh is None
    sc.feed(T0, 1_000_000_000)
    sc.close()
    assert sc.seams == 0


# ── THE HOST HALF SITS ON AN AXIS, AND THE REPEATED HOUR IS WHERE THAT SHOWS (2026-12-04) ─────────
# Residue `2026-12-02-a-session-opened-in-the-repeated-hour-reads-its-stamps-at-fold-0`. A
# `host_offset_ms` is a DIFFERENCE of two clocks, so the host half needs an axis a reader can
# reproduce. Until 2026-12-04 the writer took `.timestamp()`: a real epoch in the HOST's own zone,
# which no consumer of these files parses anything else on, and which resolves an ambiguous civil
# time at FOLD 0. The JS nodes read column 5 into `rows[].hostOffsetMs` while parsing column 0
# through `parseTimestamp`, so the two halves of one row sat on two axes.
#
# Every leg below is pinned to a fall-back morning. Elsewhere in the year the two expressions agree
# in a UTC-running test box, so a case keyed to an ordinary day passes against the broken writer.
_FALL_BACK_ZONE = "Europe/Prague"
_AMBIGUOUS = dt.datetime(2026, 10, 25, 2, 30, 0)  # 02:00-02:59 runs twice that morning


def _in_zone(tz, fn):
    """Run `fn` with the process in `tz`, and put the old zone back whatever `fn` does."""
    keep = os.environ.get("TZ")
    try:
        os.environ["TZ"] = tz
        time.tzset()
        return fn()
    finally:
        if keep is None:
            os.environ.pop("TZ", None)
        else:
            os.environ["TZ"] = keep
        time.tzset()


def test_the_HOST_half_is_zone_independent_even_in_a_REPEATED_civil_hour(tmp_path):
    """One set of civil stamps, two process zones, one `host_offset_ms`."""
    base_ns = 1_000_000_000
    seam_ns = base_ns + 400_000_000_000

    def run(tag):
        d = tmp_path / tag
        d.mkdir()
        sc = writers._SeamSidecar(str(d / "X_PPG.txt"), "ppg")
        for i in range(4):
            sc.feed(_AMBIGUOUS + dt.timedelta(milliseconds=8 * i), base_ns + 8_000_000 * i)
        sc.feed(_AMBIGUOUS + dt.timedelta(milliseconds=32), seam_ns)
        sc.close()
        (row,) = _rows(sc)
        return float(row.split(";")[5]), open(sc.path).read().split("\n")[0]

    utc_off, utc_head = _in_zone("UTC", lambda: run("utc"))
    zone_off, zone_head = _in_zone(_FALL_BACK_ZONE, lambda: run("zone"))

    assert utc_off == zone_off, ("the viewer's zone must not move a clock difference", utc_off, zone_off)
    assert utc_off == writers._phone_ms(_AMBIGUOUS + dt.timedelta(milliseconds=32)) - seam_ns / 1e6
    assert "host_axis=floating-civil-ms" in utc_head, utc_head
    assert "host_axis=floating-civil-ms" in zone_head, zone_head

    # 🔴 ANTI-VACUITY. The equality above also holds if the two zones agree, or if this hour runs
    # once. The old basis is zone-keyed by 2 h here, and the hour really does run twice.
    old_utc = _in_zone("UTC", _AMBIGUOUS.timestamp)
    old_zone = _in_zone(_FALL_BACK_ZONE, _AMBIGUOUS.timestamp)
    assert old_utc - old_zone == 7200.0, (old_utc, old_zone)
    gap = _in_zone(_FALL_BACK_ZONE, lambda: _AMBIGUOUS.replace(fold=1).timestamp() - _AMBIGUOUS.timestamp())
    assert gap == 3600.0, gap


def test_the_RESUMED_SEED_reads_the_host_clock_on_the_axis_the_ROWS_use(tmp_path):
    """`_last_row_clocks` seeds a resumed sidecar, so it is the sibling of the row writer.

    The two must move together. A seed on one axis and rows on another make the FIRST delta after
    every reconnect a fabricated step, which in a non-UTC zone is a whole zone offset wide."""
    f = tmp_path / "s.txt"
    f.write_text("Phone timestamp;a;b\n2026-10-25T02:30:00.500;599616098054140718;1\n")
    stamp = dt.datetime(2026, 10, 25, 2, 30, 0, 500000)

    def seed():
        ns, ms = writers._last_row_clocks(str(f))
        assert ns == 599616098054140718
        return ms

    utc_ms = _in_zone("UTC", seed)
    zone_ms = _in_zone(_FALL_BACK_ZONE, seed)
    assert utc_ms == zone_ms == writers._phone_ms(stamp), (utc_ms, zone_ms)

    # 🔴 ANTI-VACUITY: the old expression separates these two zones by 2 h of milliseconds.
    old_utc = _in_zone("UTC", lambda: stamp.timestamp() * 1000.0)
    old_zone = _in_zone(_FALL_BACK_ZONE, lambda: stamp.timestamp() * 1000.0)
    assert old_utc - old_zone == 7200000.0, (old_utc, old_zone)


def test_a_RESUMED_sidecar_SAYS_which_axis_the_rows_it_appends_sit_on(tmp_path):
    """A resumed file can hold rows from two writers, and its header is already written.

    One file may therefore carry an older epoch-based offset above a floating one, and nothing in the
    bytes would say so. The resume note is the only place that can."""
    stream = str(tmp_path / "X_PPG.txt")  # the CONSTRUCTOR takes the stream path, not the sidecar's
    sc = writers._SeamSidecar(stream, "ppg")
    sc.feed(T0, 1_000_000_000)
    sc.close()
    sc2 = writers._SeamSidecar(stream, "ppg")  # same path, now non-empty
    sc2.feed(T0 + dt.timedelta(milliseconds=8), 1_000_000_000 + 8_000_000)
    sc2.close()

    read = open(sc.path).read()
    assert read.count("rule=clock-seam") == 1, "the parameter line is written once"
    assert read.count("phone_ts;idx;device_step_ms") == 1, "and the column header once"
    assert "# host_axis=floating-civil-ms rows=appended-at-resume" in read, read

    # The note must not read as a SECOND parameter line: a consumer keys that line on the pair
    # `stream=` plus `bound_ms=`, so neither token may appear here.
    (note,) = [ln for ln in read.split("\n") if "rows=appended-at-resume" in ln]
    assert "stream=" not in note and "bound_ms=" not in note, note


# ── THE SEED READER, WHOLE ──────────────────────────────────────────────────────────────────────
# `_last_row_clocks` is the resume path's only reader of a written file, and it hands a clock to a
# sidecar that cannot check it. Each leg below holds ONE of its decisions: the tail bound, the lines
# it skips, the column shape it accepts, and the fields it refuses.
_SEED_STAMP = "2026-09-21T21:20:35.988"
_SEED_WHEN = dt.datetime(2026, 9, 21, 21, 20, 35, 988000)
_SEED_NS = 599616098054140718
_HEADER = "Phone timestamp;sensor timestamp [ns];x"


def _seed_row(ns=_SEED_NS, tail="1"):
    return f"{_SEED_STAMP};{ns};{tail}"


def _seed_is(got, ns=_SEED_NS):
    """The pair the seed owes: the device clock verbatim, and the host clock through ONE producer."""
    assert got is not None, "the seed refused a row it can read"
    assert got[0] == ns, got
    assert abs(got[1] - writers._phone_ms(_SEED_WHEN)) < 0.001, got
    return True


def test_the_seed_reads_4096_BYTES_of_tail_and_a_row_PAST_that_window_cannot_seed(tmp_path):
    """The bound is a real bound, and a row longer than it is unreadable rather than half-read.

    A tail read that starts INSIDE a row sees a stamp with its first character gone. Nothing in the
    bytes says so, so the refusal has to come from the column parse — which is why the far side of
    this boundary is asserted too, and why neither side is the whole-file read."""
    f = tmp_path / "s.txt"
    head = _HEADER + "\n" + _seed_row(ns=1) + "\n"

    for total, expect_seed in ((4096, True), (4097, False)):
        row = _seed_row() + ";"
        row = row + "x" * (total - len(row) - 1) + "\n"
        assert len(row) == total, len(row)
        f.write_text(head + row)
        got = writers._last_row_clocks(str(f))
        if expect_seed:
            _seed_is(got)  # the row that fits the window is read in full
        else:
            assert got is None, f"a {total}-byte row sits past the 4096-byte window: {got}"


def test_a_single_row_file_with_NO_HEADER_seeds_from_its_FIRST_byte(tmp_path):
    """The rows are the file: a stream file carries no header before its first flush is appended to.

    The tail window starts at byte 0 here, so a window that starts one byte in loses the stamp's
    leading digit and the seed refuses a file it can read."""
    f = tmp_path / "s.txt"
    f.write_text(_seed_row() + "\n")
    _seed_is(writers._last_row_clocks(str(f)))


def test_an_UNDECODABLE_byte_in_the_tail_does_not_stop_the_seed(tmp_path):
    """A torn resume can leave a part-written byte in the tail, and it is not the row's business.

    The decode replaces what it cannot read. A strict decode raises instead, which no caller of this
    reader catches: the refusal would arrive as a crash on the resume path."""
    f = tmp_path / "s.txt"
    f.write_bytes((_HEADER + "\n").encode() + b"# \xff\xfe torn\n" + (_seed_row() + "\n").encode())
    _seed_is(writers._last_row_clocks(str(f)))


def test_a_SPACE_in_a_later_column_does_not_change_the_seed(tmp_path):
    """Only columns 0 and 1 are this reader's contract, so the rest of the row is opaque to it.

    A row is split on its separator, never on whitespace: a marker column that carries a space would
    otherwise cut the row into pieces and the seed would read the last piece."""
    f = tmp_path / "s.txt"
    f.write_text(_HEADER + "\n" + _seed_row(tail="marker set") + "\n")
    _seed_is(writers._last_row_clocks(str(f)))


def test_a_COMMENT_as_the_LAST_line_is_skipped_and_the_row_above_it_seeds(tmp_path):
    """A `#` line can close a file, and the scan runs backwards, so it meets the comment first."""
    f = tmp_path / "s.txt"
    f.write_text(_HEADER + "\n" + _seed_row() + "\n# closed by the writer\n")
    _seed_is(writers._last_row_clocks(str(f)))


def test_a_SECOND_HEADER_with_no_rows_under_it_does_not_stop_the_scan(tmp_path):
    """Two exports of one stream concatenate into header, rows, header, rows.

    When the second block holds no row yet, the last line of the file is a column header. A header is
    never a row, however row-shaped it looks, and the scan must walk past it to the last real row."""
    f = tmp_path / "s.txt"
    f.write_text(_HEADER + "\n" + _seed_row() + "\n" + _HEADER + "\n")
    _seed_is(writers._last_row_clocks(str(f)))


def test_a_row_of_EXACTLY_TWO_COLUMNS_still_seeds(tmp_path):
    """Two columns are the whole contract: a phone stamp and a device clock, with nothing after."""
    f = tmp_path / "s.txt"
    f.write_text(_HEADER + "\n" + f"{_SEED_STAMP};{_SEED_NS}" + "\n")
    _seed_is(writers._last_row_clocks(str(f)))


def test_a_NEGATIVE_device_clock_seeds_AND_KEEPS_ITS_SIGN(tmp_path):
    """A device counter read before its own epoch arrives negative, and it is still a clock.

    The digit test strips a LEADING sign and nothing else, so the sign survives into the seed."""
    f = tmp_path / "s.txt"
    f.write_text(_HEADER + "\n" + _seed_row(ns=-5000) + "\n")
    _seed_is(writers._last_row_clocks(str(f)), ns=-5000)


def test_a_device_clock_that_merely_ENDS_in_digits_refuses(tmp_path):
    """§∅: a field this reader cannot read is absence, never the digits inside it.

    `X12` is not a clock. A digit test that strips the letter away would hand `int()` the whole field
    and raise on the resume path, which is the same absence arriving as a crash."""
    f = tmp_path / "s.txt"
    f.write_text(_HEADER + "\n" + f"{_SEED_STAMP};X12;1" + "\n")
    assert writers._last_row_clocks(str(f)) is None
