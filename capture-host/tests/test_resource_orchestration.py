# tepna-capture — tests/test_resource_orchestration.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""CAPTURE-HOST-RESOURCE-ORCHESTRATION-AUDIT (2026-09-05) — the failure-injection half of the change set.

Every test here PLANTS the failure the audit found and reads the evidence the fix is supposed to leave:
a row `write()` that raises inside a notification callback (§S1), an fsync that stalls the loop (§S2),
a cancel landing inside `_restart_radio`'s recovery window (§L1), a supervised task that crashes (§O2),
a retry that publishes nothing about itself (§O1), a tree walk on the event loop (§L3). None of them
asserts that an attribute exists — each drives the real code path and checks the number/log/state
that the 3am operator (or the next-morning analysis) would have to read.
"""

import asyncio
import datetime as _dt
import errno
import os
import re
import threading
import time

import pytest

import capture
import writers
from _srcscan import module_source, split_segment

_WHEN = _dt.datetime(2026, 9, 5, 2, 0, 0)


# ══════════════════════════════════════════════════════════════════════════════════════════════
# §S1 — a row write that raises inside a callback is COUNTED, not a traceback per notification
# ══════════════════════════════════════════════════════════════════════════════════════════════


class _WriteFailingFH:
    """A handle whose `write` raises the way ENOSPC does — the buffered write itself, before any flush."""

    def __init__(self, exc):
        self.exc, self.failing, self.closed, self.written = exc, True, False, []

    def write(self, text):
        if self.failing:
            raise self.exc
        self.written.append(text)

    def flush(self):
        pass

    def fileno(self):
        return 0

    def close(self):
        self.closed = True


def _row_call(w):
    """One real row write per class, with the class's own signature."""
    cls = type(w).__name__
    if cls == "StreamWriter":
        return lambda: w.write_hr(_WHEN, 0, 61, [980, 1002])
    if cls == "OxyFrameLogWriter":
        return lambda: w.write(_WHEN, {"duration": 10, "pi": 3.1})
    if cls == "HostClockLogWriter":
        return lambda: w.write(_WHEN, {"trust": "ok"})
    if cls == "RingClockLogWriter":
        return lambda: w.write(_WHEN, "rtc")
    if cls == "LinkLogWriter":
        return lambda: w.write(_WHEN, "H10", True, -60, 80)
    if cls == "OxyLifeLogWriter":

        class _T:
            def as_row(self):
                return "a;b;c"

        return lambda: w.write(_T())
    if cls == "PmdArrivalLogWriter":
        return lambda: w.write(_WHEN, "H10", 0, 1, 2, 3)
    assert cls == "Spo2CsvWriter", cls
    return lambda: w.write(_WHEN, 97, 62, 0)


_CLASSES = [c for c in dir(writers) if c.endswith("Writer")]


def _make(cls, tmp_path):
    return getattr(writers, cls)(str(tmp_path / f"{cls}.csv"), *(["hr"] if cls == "StreamWriter" else []), fsync=False)


@pytest.mark.parametrize("cls", _CLASSES)
def test_A_ROW_THE_DISK_REFUSES_IS_COUNTED_AS_LOST_AND_NEVER_RAISES_INTO_THE_CALLBACK(cls, tmp_path, caplog):
    """Every row write runs inside a bleak notification callback, on the loop, NOT on the runner's stack:
    an exception there is asyncio's default handler printing a traceback per notification (130 Hz on
    the ECG) while the runner keeps believing it records, `flush_failures` stays 0 (the write raised
    before any flush), and the night's tail is gone with no counter saying so."""
    w = _make(cls, tmp_path)
    w._fh = _WriteFailingFH(OSError(errno.ENOSPC, os.strerror(errno.ENOSPC)))
    if getattr(w, "_rr_fh", None) is not None:
        w._rr_fh = _WriteFailingFH(OSError(errno.ENOSPC, os.strerror(errno.ENOSPC)))
    write = _row_call(w)
    before = w.rows
    with caplog.at_level("WARNING"):
        for _ in range(50):
            write()  # must NOT raise — the callback has no catcher
    assert w.rows == before, "a row that never landed must not be counted as recorded"
    assert w.rows_lost >= 50, (cls, w.rows_lost)
    assert w.flush_failures == 0, "the write raised BEFORE any flush — that counter cannot see it"
    assert caplog.text.count("ROW LOST") == 1, "the onset, once; not one line per notification"
    assert "ENOSPC" in caplog.text
    # RECOVERY names the damage — the count is the whole point of the counter
    w._fh.failing = False
    if getattr(w, "_rr_fh", None) is not None:
        w._rr_fh.failing = False
    with caplog.at_level("INFO"):
        w.flush()
    assert re.search(r"writing again, after 0 failed flush\(es\) and \d+ lost row\(s\)", caplog.text), caplog.text
    lost_then = w.rows_lost
    write()
    assert w.rows == before + 1 and w.rows_lost == lost_then, "after recovery, rows land and are counted"
    w.close()  # a sample writer left open leaks the process-global counter


def test_A_LATE_ROW_ON_A_CLOSED_HANDLE_IS_A_LOST_ROW_NOT_A_CRASH(tmp_path, caplog):
    """THE STALE-COMPLETION CASE without a generation counter: a notification delivered after the runner
    closed its writer raises `ValueError: I/O operation on closed file` — inside the callback. It is
    counted as lost; the evidence the audit's §23 "generations" item wanted, for one line of code."""
    w = writers.StreamWriter(str(tmp_path / "late.txt"), "ecg", fsync=False)
    w.write_ecg(_WHEN, 0, 0.0, 1)
    w.close()
    with caplog.at_level("WARNING"):
        w.write_ecg(_WHEN, 1, 7.7, 2)  # the late one
    assert w.rows == 1 and w.rows_lost == 1
    assert "ROW LOST" in caplog.text and "ValueError" in caplog.text


def test_THE_RR_SIDECAR_LOSS_IS_COUNTED_TOO(tmp_path):
    """`write_hr` fans out to a second handle; a loss there is invisible to `rows` (which counts HR rows)
    and must still reach `rows_lost`."""
    w = writers.StreamWriter(str(tmp_path / "hr.txt"), "hr", fsync=False)
    w._rr_fh = _WriteFailingFH(OSError(errno.EIO, "eio"))
    w.write_hr(_WHEN, 0, 60, [1000, 1000, 1000])
    assert w.rows == 1, "the HR row landed"
    assert w.rows_lost == 3, "the three RR rows did not"

    # ══════════════════════════════════════════════════════════════════════════════════════════════
    # §S2 — the fsync is MEASURED, a slow one names itself once, and it is OFF THE EVENT LOOP
    # ══════════════════════════════════════════════════════════════════════════════════════════════
    w.close()  # a sample writer left open leaks the process-global counter


def _inline_fsync(monkeypatch):
    """Run the barrier on the CALLER's thread so a test can assert the measurement it just caused.

    The seam is `_submit_fsync`, not the worker: swapping it exercises `_do_fsync` — the code that
    actually runs in production — rather than a test-only reimplementation of it. Every §S2 test below
    that asserts a number immediately after `flush()` needs this, because in production that number
    arrives on another thread a moment later."""
    monkeypatch.setattr(writers, "_submit_fsync", lambda dup, health: writers._do_fsync(dup, health))


@pytest.mark.parametrize("cls", _CLASSES)
def test_A_SLOW_FSYNC_IS_A_NUMBER_IN_THE_WRITER_AND_ONE_WARNING(cls, tmp_path, monkeypatch, caplog):
    # drive the class's flush with fsync ON, against a planted 300 ms os.fsync
    _inline_fsync(monkeypatch)
    w = getattr(writers, cls)(str(tmp_path / f"{cls}-f.csv"), *(["hr"] if cls == "StreamWriter" else []), fsync=True)
    # the threshold is lowered so eight classes × two flushes do not cost 5 s of wall clock; the real
    # 250 ms figure is pinned once, below, on the writer the ECG rides
    monkeypatch.setattr(writers._FlushHealth, "SLOW_FSYNC_MS", 20.0)
    monkeypatch.setattr(writers.os, "fsync", lambda fd: time.sleep(0.03))
    with caplog.at_level("WARNING"):
        w.flush()
        w.flush()
    assert w.fsync_max_ms >= 20, (cls, w.fsync_max_ms)
    # A strap's HR stream owns TWO files, and each has its own barrier: the HR rows and the RR rows.
    files = 2 if cls == "StreamWriter" else 1
    assert caplog.text.count("SLOW fsync") == files, "once per file — the max lives in STATUS"
    w.close()


def test_THE_SLOW_FSYNC_THRESHOLD_IS_250_MS(tmp_path, monkeypatch, caplog):
    """250 ms is ~32 ECG samples at 130 Hz queued behind one syscall — the point at which the host
    stamps of every other stream are visibly late. Below it: measured, silent. At it: named once."""
    assert writers._FlushHealth.SLOW_FSYNC_MS == 250.0
    _inline_fsync(monkeypatch)
    w = writers.StreamWriter(str(tmp_path / "t.txt"), "ecg", fsync=True)
    monkeypatch.setattr(writers.os, "fsync", lambda fd: time.sleep(0.26))
    with caplog.at_level("WARNING"):
        w.flush()
    assert w.fsync_max_ms >= 250 and "SLOW fsync" in caplog.text
    # ∅ THE RETIRED CLAIM. The line used to say the stall happened "on the event loop"; it does not
    # any more, and a warning that kept saying so would be a fabricated finding about capture.
    assert "on the event loop" not in caplog.text
    assert "capture was not stalled by it" in caplog.text
    w.close()


def test_A_FAST_FSYNC_SAYS_NOTHING_BUT_STILL_MEASURES(tmp_path, monkeypatch, caplog):
    _inline_fsync(monkeypatch)
    w = writers.StreamWriter(str(tmp_path / "q.txt"), "ecg", fsync=True)
    monkeypatch.setattr(writers.os, "fsync", lambda fd: None)
    with caplog.at_level("WARNING"):
        w.flush()
    assert "SLOW fsync" not in caplog.text
    assert 0.0 <= w.fsync_max_ms < 250
    assert w._health.fsync_last_ms == pytest.approx(w.fsync_max_ms)
    w.close()


def test_THE_BARRIER_IS_QUEUED_NOT_PAID_BY_THE_CALLER(tmp_path, monkeypatch):
    """🟢 THE FIX. `flush()` must return without waiting on the disk — that wait is what put every
    device's host stamps behind every other device's barrier, measured at 252–1702 ms over six nights.
    The caller now pays a queue put; the worker pays the disk."""
    submitted = []
    monkeypatch.setattr(writers, "_submit_fsync", lambda dup, health: submitted.append((dup, health)))
    monkeypatch.setattr(writers.os, "fsync", lambda fd: pytest.fail("fsync ran on the caller's thread"))
    w = writers.StreamWriter(str(tmp_path / "a.txt"), "ecg", fsync=True)
    w.flush()
    assert len(submitted) == 1, "the barrier was handed off, exactly once"
    os.close(submitted[0][0])
    w.close()


def test_ONE_OUTSTANDING_BARRIER_PER_FILE_NOT_A_BACKLOG(tmp_path, monkeypatch):
    """Coalescing. A disk slow enough to matter is slow enough for the next flush to arrive first, and
    a queue that grows one entry per flush would hold an fd per entry and sync data already covered by
    the barrier ahead of it. The second flush is a no-op until the first completes."""
    submitted = []
    monkeypatch.setattr(writers, "_submit_fsync", lambda dup, health: submitted.append((dup, health)))
    w = writers.StreamWriter(str(tmp_path / "b.txt"), "ecg", fsync=True)
    w.flush()
    w.flush()
    w.flush()
    assert len(submitted) == 1, "three flushes, one outstanding barrier"
    dup, health = submitted[0]
    writers._do_fsync(dup, health)  # the worker completes it...
    w.flush()
    assert len(submitted) == 2, "...and the next flush may queue again"
    os.close(submitted[1][0])
    w.close()


def test_THE_WORKER_SYNCS_A_DUP_SO_A_CLOSED_WRITER_CANNOT_MISDIRECT_IT(tmp_path, monkeypatch):
    """🔴 THE SAFETY ARGUMENT, planted. A pending barrier must not be able to touch a descriptor the
    writer has since closed — the OS reuses fd numbers, so syncing a raw `fileno()` after close could
    sync an unrelated file and report it under this path. The worker holds its own `dup` of the same
    open file description, so a closed writer is harmless.

    Asserted by the number rather than by reading the code: the fd handed to the worker differs from
    the writer's own, and the barrier still succeeds after the writer is fully closed."""
    submitted = []
    monkeypatch.setattr(writers, "_submit_fsync", lambda dup, health: submitted.append((dup, health)))
    w = writers.StreamWriter(str(tmp_path / "c.txt"), "ecg", fsync=True)
    own_fd = w._fh.fileno()
    w.flush()
    dup, health = submitted[0]
    assert dup != own_fd, "the worker must not be handed the writer's own descriptor"
    w.close()  # the writer's fd is gone...
    synced = []
    monkeypatch.setattr(writers.os, "fsync", lambda fd: synced.append(fd))
    writers._do_fsync(dup, health)  # ...and the barrier still runs, on the dup
    assert synced == [dup]
    assert health.fsync_last_ms >= 0.0, "and it is still measured"


def test_THE_WORKER_ALWAYS_CLOSES_ITS_DUP_EVEN_WHEN_THE_SYNC_FAILS(tmp_path, monkeypatch):
    """A leaked descriptor per flush would exhaust the daemon's fd budget over a night faster than any
    capture bug. Both arms: a clean sync and a failing one."""
    w = writers.StreamWriter(str(tmp_path / "d.txt"), "ecg", fsync=True)
    for boom in (False, True):
        dup = os.dup(w._fh.fileno())
        if boom:
            monkeypatch.setattr(writers.os, "fsync", lambda fd: (_ for _ in ()).throw(OSError("EIO")))
        writers._do_fsync(dup, w._health)
        with pytest.raises(OSError):
            os.fstat(dup)  # closed → the descriptor is gone
    w.close()


def test_A_DUP_ALREADY_CLOSED_IS_NOT_AN_ERROR_AND_STILL_RECORDS(tmp_path, monkeypatch):
    """The drain and the worker can race for the same barrier. A double close must not raise out of
    the worker — an exception there kills the thread, and the next flush would silently never sync."""
    w = writers.StreamWriter(str(tmp_path / "f.txt"), "ecg", fsync=True)
    dup = os.dup(w._fh.fileno())
    monkeypatch.setattr(writers.os, "fsync", lambda fd: None)
    os.close(dup)  # closed under the worker
    writers._do_fsync(dup, w._health)  # must not raise
    assert w._health.fsync_last_ms >= 0.0, "the barrier is still recorded as having run"
    w.close()


def test_A_VANISHED_HANDLE_QUEUES_NOTHING_AND_IS_NOT_AN_ERROR(tmp_path, monkeypatch):
    """∅ A writer whose handle is already closed has no barrier to take, and that is not a failure —
    the rows it wrote are in the kernel either way. It must not raise into a notification callback."""
    submitted = []
    monkeypatch.setattr(writers, "_submit_fsync", lambda dup, health: submitted.append(dup))
    h = writers._FlushHealth(str(tmp_path / "gone.txt"))
    fh = open(tmp_path / "gone.txt", "w")
    fh.close()
    h.fsync(fh)  # ValueError from fileno() on a closed handle
    assert submitted == [] and h._fsync_pending is False


def test_THE_WORKER_STARTS_RUNS_AND_DRAINS_FOR_REAL(tmp_path):
    """The real thread, end to end — no seam, because the seam is what every other test replaces and
    something must exercise the thing itself.

    Covers the three states `_submit_fsync` distinguishes: no worker yet (start one), a live worker
    (reuse it), and a worker that has exited via the drain sentinel (start a fresh one). That last arm
    is the one that matters in production: a drain at shutdown must not leave the process unable to
    sync if anything writes afterwards."""
    writers._drain_fsync(timeout=0.1)  # whatever earlier tests left: start from no worker
    h = writers._FlushHealth(str(tmp_path / "real.txt"))
    fh = open(tmp_path / "real.txt", "w")
    fh.write("x")

    writers._submit_fsync(os.dup(fh.fileno()), h)  # arm 1: no worker → start one
    t1 = writers._FSYNC_THREAD
    assert t1 is not None and t1.is_alive(), "the worker starts on first use"

    writers._submit_fsync(os.dup(fh.fileno()), h)  # arm 2: live worker → reuse it
    assert writers._FSYNC_THREAD is t1, "a live worker is reused, never duplicated"

    writers._drain_fsync(timeout=5.0)  # the sentinel returns the worker
    assert not t1.is_alive(), "the drain joined it"
    assert h.fsync_last_ms >= 0.0, "both barriers completed before the drain returned"

    writers._submit_fsync(os.dup(fh.fileno()), h)  # arm 3: dead worker → start a fresh one
    assert writers._FSYNC_THREAD is not t1, "a drained worker does not leave the process unable to sync"
    writers._drain_fsync(timeout=5.0)
    fh.close()


def test_THE_WORKER_LOOP_DRAINS_EVERY_ITEM_THEN_RETURNS_ON_THE_SENTINEL(tmp_path, monkeypatch):
    """The worker loop, driven ON THIS THREAD — and that is the point, not a convenience.

    `_fsync_worker` only ever runs on a background thread in production, and coverage does not
    attribute threaded lines to the test that started them. So mutmut saw NO covering test and every
    mutant of this function survived unexamined: swapping the queued fd for the health object, passing
    `None`, dropping an argument, reading `item[2]`, and inverting the sentinel check. Seven of them,
    none of which any assertion could see. Calling the loop directly makes it ordinary covered code.

    Pins three things at once: every queued item is processed, IN ORDER, with its own pair of
    arguments; and the sentinel — and only the sentinel — ends the loop."""
    seen = []
    monkeypatch.setattr(writers, "_do_fsync", lambda dup, health: seen.append((dup, health)))
    h1 = writers._FlushHealth(str(tmp_path / "one.txt"))
    h2 = writers._FlushHealth(str(tmp_path / "two.txt"))
    writers._FSYNC_Q.put((11, h1))
    writers._FSYNC_Q.put((22, h2))
    writers._FSYNC_Q.put(None)
    writers._fsync_worker()  # returns at the sentinel, or this test hangs
    assert seen == [(11, h1), (22, h2)], (
        "each item is passed through whole and in order — fd first, its own health second"
    )
    assert writers._FSYNC_Q.empty(), "the sentinel was consumed, not left for the next worker"


def test_A_FRESH_FLUSH_HEALTH_STARTS_FROM_A_KNOWN_STATE(tmp_path):
    """The constructor contract, every field. Five `__init__` mutants survived the diff-scoped gate —
    `self.path = None` among them — because nothing asserted the starting state, only what happened
    after something went wrong.

    ⚠️ Four of those five are on lines this branch never touched. The gate scopes by FUNCTION, not by
    line, so adding one attribute to a constructor pulls every pre-existing assignment into the PR's
    scope. They are closed here rather than argued about — a constructor is cheap to pin and the next
    person to add a field should not inherit the argument."""
    path = str(tmp_path / "fresh.txt")
    h = writers._FlushHealth(path)
    assert h.path == path, "the path is what every warning line names — a None here mislabels them all"
    assert h.failures == 0 and h.rows_lost == 0
    assert h.fsync_max_ms is None and h.fsync_last_ms is None, "no barrier timed is absence, not a fast barrier"
    assert h._failing is False, "a fresh writer is not failing, and `not None` would agree wrongly"
    assert h._slow_said is False, "nothing has been said yet"
    assert h._fsync_pending is False, "no barrier is outstanding before the first flush"


def test_THE_BARRIER_DURATION_IS_CONVERTED_EXACTLY(tmp_path, monkeypatch):
    """`* 1000.0` mutated to `* 1001.0` survived, and the reason is worth stating: every existing
    assertion about this number is a TOLERANCE (`>= 250`, `< 250`, `>= 0`), and a 0.1 % error passes
    all of them. Timing noise on a real disk is orders of magnitude larger, so no test that measures a
    real barrier can ever see it.

    Controlling the clock instead of tolerating it makes the conversion exact and the mutant visible —
    seconds → milliseconds is arithmetic, not a measurement, and arithmetic can be asserted exactly."""
    ticks = iter([10.0, 11.5])  # t0, then the reading after the barrier
    monkeypatch.setattr(writers._time, "monotonic", lambda: next(ticks))
    monkeypatch.setattr(writers.os, "fsync", lambda fd: None)
    h = writers._FlushHealth(str(tmp_path / "ms.txt"))
    fh = open(tmp_path / "ms.txt", "w")
    writers._do_fsync(os.dup(fh.fileno()), h)
    assert h.fsync_last_ms == 1500.0, "1.5 s is 1500 ms exactly, not 1501.5"
    assert h.fsync_max_ms == 1500.0
    fh.close()


def test_THE_WORKER_THREAD_IS_A_NAMED_DAEMON(tmp_path):
    """🔴 `daemon=True` is load-bearing and nothing observed it. A non-daemon thread keeps the
    interpreter alive at shutdown, so a mutant flipping it turns every clean stop into a hang — the
    exact failure `_drain_fsync`'s bound exists to prevent, arriving by the other door.

    The NAME is not cosmetic either: it is how an operator reading a stack dump on the box tells this
    thread from bleak's, and an unnamed thread shows as `Thread-N`."""
    writers._drain_fsync(timeout=0.1)
    h = writers._FlushHealth(str(tmp_path / "n.txt"))
    fh = open(tmp_path / "n.txt", "w")
    writers._submit_fsync(os.dup(fh.fileno()), h)
    t = writers._FSYNC_THREAD
    assert t is not None
    assert t.daemon is True, "a non-daemon worker would hold the interpreter open at shutdown"
    assert t.name == "tepna-fsync", "the thread must be findable by name in a stack dump"
    writers._drain_fsync(timeout=5.0)
    fh.close()


def test_THE_EXIT_DRAIN_IS_BOUNDED_SO_A_WEDGED_DISK_CANNOT_HOLD_SHUTDOWN(tmp_path, monkeypatch):
    """🔴 THE BOUND IS THE POINT, and nothing observed it until now — `t.join(timeout)` mutated to
    `t.join(None)` survived the diff-scoped gate on the commit that introduced it.

    `_drain_fsync` exists so a clean shutdown does not return before the night's tail reaches the
    platter. It is BOUNDED so the opposite failure cannot happen: a disk that has stopped answering
    must not hold the daemon open forever, because the rows are already in the kernel and the machine
    needs to be able to stop. An unbounded join turns a storage stall into a daemon that will not die.

    Killed by TIME, not by a hang: the worker is busy for 0.6 s and the drain is given 0.05 s, so an
    unbounded join is caught by the elapsed assertion rather than by the suite timing out — a hang
    reads as 'killed' to the mutation runner while telling a human nothing."""
    writers._drain_fsync(timeout=0.1)  # start from a known state
    h = writers._FlushHealth(str(tmp_path / "slow.txt"))
    fh = open(tmp_path / "slow.txt", "w")
    monkeypatch.setattr(writers.os, "fsync", lambda fd: time.sleep(0.6))
    writers._submit_fsync(os.dup(fh.fileno()), h)
    t0 = time.monotonic()
    writers._drain_fsync(timeout=0.05)
    elapsed = time.monotonic() - t0
    assert elapsed < 0.4, f"the drain waited {elapsed:.2f}s on a busy worker — the bound is not applied"
    writers._drain_fsync(timeout=5.0)  # now let it finish, so the thread does not leak
    while not writers._FSYNC_Q.empty():  # and drop the surplus sentinel this test queued
        writers._FSYNC_Q.get_nowait()
    fh.close()


def test_THE_EXIT_DRAIN_WAITS_THE_FIVE_SECOND_POLICY_BOUND_WHEN_NO_CALLER_NAMES_ONE(monkeypatch):
    """🔴 THE DEFAULT IS THE ONLY BOUND THE SHUTDOWN PATH EVER USES, and the equivalence ledger
    classed it `untestable-by-design` on the reading that an introspection of the function object is
    the only instrument. `_atexit.register(_drain_fsync)` passes no argument, so the literal `5.0` IS
    the production bound, and every other call in the tree names its own number.

    A fake worker observes the value the drain HANDS to `join`, which is behaviour rather than
    introspection — so this kills the `5.0` -> `6.0` mutant without touching `__defaults__`, whose
    assertion the mutation harness replaces with a dispatcher and blinds four whole functions.

    Measured with a planted `6.0`: this test fails and the rest of the file passes, which is what
    makes the ledger entry a refuted claim rather than an untestable one."""
    joined: list[float | None] = []
    queued: list[object] = []

    class _FakeWorker:
        def is_alive(self):
            return True

        def join(self, timeout=None):
            joined.append(timeout)

    class _FakeQueue:
        def put(self, item):
            queued.append(item)

    monkeypatch.setattr(writers, "_FSYNC_THREAD", _FakeWorker())
    monkeypatch.setattr(writers, "_FSYNC_Q", _FakeQueue())

    writers._drain_fsync()

    assert queued == [None], "the drain must queue the stop sentinel before it waits"
    assert joined == [5.0], f"the drain waited {joined} with no caller-supplied bound, not 5.0 s"

    src = module_source("writers.py")
    assert "_atexit.register(_drain_fsync)" in src, (
        "the shutdown hook no longer registers the drain bare, so the default is not the exit bound"
    )


def test_A_BARRIER_EXACTLY_AT_THE_THRESHOLD_IS_NAMED(tmp_path, caplog):
    """The boundary, both sides. `SLOW_FSYNC_MS` is documented as the point at which the disk is
    struggling, so AT it must warn — `>=` mutated to `>` survived, which means the threshold's own
    definition was untested at the only value where the two differ.

    Also pins the message the operator actually reads, including the clause that REPLACED the retired
    "on the event loop": a truncated format string survived too, so nothing was asserting the text."""
    thr = writers._FlushHealth.SLOW_FSYNC_MS
    with caplog.at_level("WARNING"):
        writers._FlushHealth(str(tmp_path / "at.txt")).note_fsync(thr)
    assert "SLOW fsync" in caplog.text, "at the threshold it must be named"
    assert "capture was not stalled by it" in caplog.text
    assert "off-loop worker" in caplog.text
    assert "on the event loop" not in caplog.text, "the retired claim must not come back"
    caplog.clear()
    with caplog.at_level("WARNING"):
        writers._FlushHealth(str(tmp_path / "below.txt")).note_fsync(thr - 0.001)
    assert "SLOW fsync" not in caplog.text, "just below it stays silent"


def test_A_BARRIER_EQUAL_TO_THE_MAXIMUM_DOES_NOT_REPLACE_IT():
    """`note_fsync` keeps a high-water mark with `max(self.fsync_max_ms, ms)`. `max` returns its FIRST
    argument when the two compare equal, so a mutant that swaps the arguments differs from the source
    only where a completed barrier EQUALS the recorded maximum.

    One input separates them. `0.0` and `-0.0` compare equal and are not the same number, so a
    needless re-record shows in the sign. The earlier `if ms > self.fsync_max_ms` form of this line
    carried the same near-equivalence as a `>=` mutant, and a probe of 82,814 barriers over 4,009
    sequences found this sign the only differing input (#6484)."""
    h = writers._FlushHealth("/x/hw.txt")
    h.note_fsync(0.0)
    h.note_fsync(-0.0)
    assert repr(h.fsync_max_ms) == "0.0", "an equal barrier leaves the maximum alone, sign and all"
    assert repr(h.fsync_last_ms) == "-0.0", "and the LAST barrier is always the one just completed"


def test_THE_DRAIN_IS_A_NO_OP_WHEN_NOTHING_EVER_STARTED():
    """∅ Draining with no worker must not hang or raise — the state of every process that never wrote
    a file, including most of this suite."""
    writers._drain_fsync(timeout=0.1)
    writers._drain_fsync(timeout=0.1)


def _status_calls_with_a_counter_of_one_file(src: str) -> list[int]:
    """The lines of each `_set(…)` call that reads a write counter off one object."""
    import ast

    names = {"flush_failures", "rows_lost", "fsync_max_ms", "fsync_failures"}
    return [
        call.lineno
        for call in ast.walk(ast.parse(src))
        if isinstance(call, ast.Call) and isinstance(call.func, ast.Name) and call.func.id == "_set"
        if any(isinstance(n, ast.Attribute) and n.attr in names for n in ast.walk(call))
    ]


def test_NO_RUNNER_PUBLISHES_A_WRITE_COUNTER_OF_ONE_FILE():
    """A status row is per device and a counter is per file, so each runner publishes `writer_health` over all
    its files. The runner tests drive each site that exists; this one holds the rule for the next one."""
    found = _status_calls_with_a_counter_of_one_file
    assert found(module_source("capture.py")) == [], "use writers.writer_health"
    assert found("_set(name, rows_lost=wr.rows_lost)") == [1], "the scan finds the form it forbids"
    assert found("_set(name, **writer_health([wr]))\nemit(rows_lost=wr.rows_lost)") == []


class _W:
    def __init__(self, failures=0, lost=0, slow=None, barriers=0):
        self.flush_failures, self.rows_lost, self.fsync_max_ms = failures, lost, slow
        self.fsync_failures = barriers


def test_WRITER_HEALTH_covers_every_writer_of_the_link():
    """A loss on one stream does not hide behind a healthy sibling, whichever one wrote last. That every
    runner calls the helper is `tests/test_runner_duties.py`."""
    bad, good = _W(2, 5, 40.0, 6), _W(1, 0, 7.5, 1)
    want = {"flush_failures": 3, "rows_lost": 5, "fsync_max_ms": 40.0, "fsync_failures": 7}
    assert writers.writer_health([bad, good]) == want
    assert writers.writer_health([good, None, bad]) == want, "a stream that is not open is skipped"


def test_WRITER_HEALTH_with_no_timed_barrier_is_NULL_and_not_zero():
    want = {"flush_failures": 0, "rows_lost": 0, "fsync_max_ms": None, "fsync_failures": 0}
    assert writers.writer_health([_W(), None]) == want
    assert writers.writer_health([_W(), _W(slow=0.0)])["fsync_max_ms"] == 0.0, "a measured zero stays"


# ══════════════════════════════════════════════════════════════════════════════════════════════
# §O1 — a retry is a published state, and the backoff is jittered (only the backoff)
# ══════════════════════════════════════════════════════════════════════════════════════════════


@pytest.fixture
def _fresh(monkeypatch):
    capture._STOP = asyncio.Event()
    capture._RECOVER = asyncio.Event()
    capture.STATUS["devices"] = {}
    capture.STATUS.pop("tasks", None)
    capture.STATUS.pop("loop", None)
    yield


def test_RETRY_SLEEP_PUBLISHES_ATTEMPT_AND_NEXT_AT_THEN_CLEARS(_fresh, monkeypatch):
    """Until now a runner parked in its backoff sleep published NOTHING: `connected` stayed at whatever it
    last read and there was no way to tell "retrying in 3 min" from "wedged". AirCANnect publishes
    attempt + next-retry per link; this is the same, without the state machine."""
    seen = {}
    real = asyncio.sleep

    async def rec(s):
        seen["during"] = dict(capture.STATUS["devices"]["H10"]["retry"])
        seen["slept"] = s
        await real(0)

    monkeypatch.setattr(capture.asyncio, "sleep", rec)
    t0 = time.time()
    waited = asyncio.run(capture._retry_sleep("H10", 40.0, "backoff", 3))
    d = seen["during"]
    assert d["attempt"] == 3 and d["why"] == "backoff"
    assert 36.0 <= d["wait_s"] <= 44.0 and 36.0 <= waited <= 44.0, "±10 % jitter on the backoff"
    assert seen["slept"] == pytest.approx(waited)
    assert abs(d["next_at_ms"] - (t0 * 1000 + waited * 1000)) < 2000
    assert capture.STATUS["devices"]["H10"]["retry"] is None, "cleared on the way out"


@pytest.mark.parametrize("why", ["charging", "stalled", "not_worn"])
def test_ONLY_THE_ERROR_BACKOFF_IS_JITTERED(_fresh, monkeypatch, why):
    """Charging / stall / not-worn waits are DELIBERATE intervals with their own semantics (the charge
    poll ticks, the stall reconnect is a measured link-loss window) — jittering them would move the
    numbers other tests pin. The jitter exists to de-synchronise the three runners' error retries."""
    real = asyncio.sleep
    monkeypatch.setattr(capture.asyncio, "sleep", lambda s: real(0))
    for _ in range(20):
        assert asyncio.run(capture._retry_sleep("X", 30.0, why, 1)) == 30.0


def test_THE_JITTER_IS_REALLY_RANDOM_NOT_A_FIXED_OFFSET(_fresh, monkeypatch):
    real = asyncio.sleep
    monkeypatch.setattr(capture.asyncio, "sleep", lambda s: real(0))
    waits = {asyncio.run(capture._retry_sleep("X", 100.0, "backoff", 1)) for _ in range(30)}
    assert len(waits) > 5 and all(90.0 <= w <= 110.0 for w in waits), waits


def test_RETRY_IS_CLEARED_EVEN_WHEN_THE_SLEEP_IS_CANCELLED(_fresh):
    """A runner replaced mid-backoff (`register_runner` hot-swap) must not leave a `retry` block on the
    card that the new runner never clears."""

    async def go():
        t = asyncio.ensure_future(capture._retry_sleep("H10", 60.0, "backoff", 2))
        await asyncio.sleep(0)
        assert capture.STATUS["devices"]["H10"]["retry"]["attempt"] == 2
        t.cancel()
        with pytest.raises(asyncio.CancelledError):
            await t

    asyncio.run(go())
    assert capture.STATUS["devices"]["H10"]["retry"] is None


def test_EVERY_ERROR_BACKOFF_SITE_IN_THE_FOUR_RUNNERS_COUNTS_ATTEMPTS():
    """Four runners, one schedule (run_muse_athena joined on 2026-11-15): each `backoff = 5` reset also resets `attempt`, and each error sleep
    goes through `_retry_sleep(..., "backoff", attempt)`. A runner that kept a bare `asyncio.sleep(backoff)`
    would be the one whose card never shows a retry."""
    src = module_source("capture.py")
    assert src.count("backoff: float = 5\n") == 4 or src.count("backoff: float = 5") == 4
    assert src.count('await _retry_sleep(name, backoff, "backoff", attempt)') == 4
    # WHITESPACE-TOLERANT, not a pinned spelling: `ruff format` splits the `;` compound statement
    # these three sites used, so an exact-text count read 0 where the property still held. The
    # property is that the backoff reset and the attempt reset are ADJACENT, not how they are laid out.
    assert len(re.findall(r"backoff = 5\s+attempt = 0", src)) == 4, "the data-flow resets clear the attempt count too"
    assert "asyncio.sleep(backoff)" not in src, "a bare backoff sleep publishes nothing"


# ══════════════════════════════════════════════════════════════════════════════════════════════
# §L1 — the global recovery gate is released on the way OUT, not only on the way through
# ══════════════════════════════════════════════════════════════════════════════════════════════


def test_A_CANCEL_INSIDE_THE_RESTART_WINDOW_DOES_NOT_LEAVE_RECOVER_SET_FOREVER(_fresh, monkeypatch):
    """`_RECOVER` is set by `_restart_radio` and cleared by nothing else. A cancel landing in its 5 s
    settle (the watchdog's own supervisor, shutdown, a hot-swap) used to leave every runner parked at
    `_RECOVER.is_set()` for the life of the process — the audit's one genuine WEDGE-EVERYTHING path."""

    async def fake(*args, timeout=45):
        return 0, "bluetooth: active"

    monkeypatch.setattr(capture.helper_path, "resolve", lambda n: "/bin/sh")
    monkeypatch.setattr(capture, "_run_helper", fake)

    async def go():
        t = asyncio.ensure_future(capture._restart_radio())
        for _ in range(20):
            await asyncio.sleep(0)
            if capture._RECOVER.is_set():
                break
        assert capture._RECOVER.is_set(), "the gate closes during the settle"
        t.cancel()
        with pytest.raises(asyncio.CancelledError):
            await t

    asyncio.run(go())
    assert not capture._RECOVER.is_set(), "…and must be open again after a cancel"


def test_EVERY_RECOVER_SET_SITE_HAS_A_FINALLY():
    """Three sites set the gate; all three must release in a `finally`. Counted as a set, not a floor,
    so a fourth site added without one reds this."""
    src = module_source("capture.py")
    sites = [m.start() for m in re.finditer(r"_RECOVER\.set\(\)", src)]
    assert len(sites) == 3, len(sites)
    for at in sites:
        # 3200, not 2500: the window is a PROXIMITY proxy, and the 2026-09-28 reformat pushed the
        # furthest `set()`→`finally:` distance from 2447 to 2691 characters by splitting lines.
        # The property is unchanged; only how many characters "nearby" takes.
        window = src[at : at + 3200]
        assert "finally:" in window, src[at - 200 : at + 300]
        after = split_segment(window, "finally:", 1, where=f"capture.py (the _RECOVER.set() at {at})", maxsplit=1)
        assert "_RECOVER.clear()" in after[:1500], src[at : at + 400]


# ══════════════════════════════════════════════════════════════════════════════════════════════
# §O2 — a supervised task's crash is a FIELD, and the four bare create_task starters are supervised
# ══════════════════════════════════════════════════════════════════════════════════════════════


@pytest.mark.sets_capture_events
def test_A_SUPERVISED_CRASH_LANDS_IN_STATUS_TASKS(_fresh, monkeypatch):
    real = asyncio.sleep
    n = {"k": 0}

    async def boom():
        n["k"] += 1
        if n["k"] >= 3:
            capture._STOP.set()
            return
        raise RuntimeError(f"planted crash {n['k']}")

    monkeypatch.setattr(capture.asyncio, "sleep", lambda s: real(0))
    asyncio.run(capture.keep_running(boom, "planted poller"))
    rec = capture.STATUS["tasks"]["planted poller"]
    assert rec["crashes"] == 2
    assert "planted crash 2" in rec["last_error"]
    assert abs(rec["restart_at_ms"] - time.time() * 1000) < 60_000


def test_THE_FOUR_FORMERLY_BARE_STARTERS_ARE_SUPERVISED():
    """Measured 2026-09-05: four long-lived loops were started with a bare `create_task` — the AS11 shadow
    detector, CPAP auto-start, the CPAP stored-spool pull and the O2Ring presence scan. An exception in
    any of them retired the task silently (the exact failure `keep_running`'s docstring describes) and
    the box carried on believing it was, e.g., watching for AS11 sessions. Each must now go through
    `keep_running` with a label, which is what makes its crash a STATUS field."""
    src = module_source("capture.py")
    for label in ("AS11 shadow detector", "CPAP auto-start", "CPAP stored-spool pull", "O2Ring presence scan"):
        # TOLERANT OF THE CALL BEING SPLIT. This required the literal `keep_running(lambda: ` and a
        # literal `"label"))`; the reformat puts `keep_running(` and its lambda on separate lines and
        # adds a magic trailing comma before the closing parens, so the old pattern matched none of
        # the four while every one of them is still supervised. The property — this label is started
        # through keep_running — is what is matched, not its layout.
        assert re.search(r"keep_running\(\s*lambda:[\s\S]{0,1600}?\"" + re.escape(label) + r"\",?\s*\)", src), label


# ══════════════════════════════════════════════════════════════════════════════════════════════
# §O1 — the coordination gates are ONE queryable snapshot
# ══════════════════════════════════════════════════════════════════════════════════════════════


@pytest.mark.sets_capture_events
def test_GATE_STATE_REPORTS_EVERY_GATE_A_RUNNER_CAN_BLOCK_ON(_fresh, monkeypatch):
    async def go():
        capture._OXYII_PAUSE = asyncio.Event()
        capture._CONNECT_LOCK = asyncio.Lock()
        base = capture.gate_state()
        assert base == {
            "recover": False,
            "oxyii_pause": False,
            "polar_paused": [],
            "connect_lock": False,
            "offline_slot": None,
            "stop": False,
        }
        capture._RECOVER.set()
        capture._OXYII_PAUSE.set()
        capture._POLAR_PAUSED.add("H10")
        monkeypatch.setattr(capture.offline_lock, "busy_with", lambda: "RingA")
        async with capture._CONNECT_LOCK:
            g = capture.gate_state()
        assert g == {
            "recover": True,
            "oxyii_pause": True,
            "polar_paused": ["H10"],
            "connect_lock": True,
            "offline_slot": "RingA",
            "stop": False,
        }
        capture._POLAR_PAUSED.discard("H10")

    asyncio.run(go())


@pytest.mark.sets_capture_events
def test_STATUS_LOOP_WRITES_THE_GATES(_fresh, tmp_path, monkeypatch):
    real = asyncio.sleep

    async def stop_sleep(s):
        capture._STOP.set()
        await real(0)

    monkeypatch.setattr(capture.asyncio, "sleep", stop_sleep)
    monkeypatch.setattr(capture, "gate_state", lambda: {"recover": True, "planted": 1})
    asyncio.run(capture.status_loop(str(tmp_path), 120))
    import json

    with open(capture.status_path(str(tmp_path), capture.INSTANCE)) as f:
        assert json.load(f)["gates"] == {"recover": True, "planted": 1}


# ══════════════════════════════════════════════════════════════════════════════════════════════
# §L2 — event-loop latency is measured; a blocking call anywhere is a number, and a big one logs once
# ══════════════════════════════════════════════════════════════════════════════════════════════


@pytest.mark.sets_capture_events
def test_LOOP_MONITOR_SEES_A_PLANTED_BLOCKING_CALL(_fresh, caplog):
    """A `time.sleep(0.15)` on the loop — the shape of a slow fsync or a tree walk — must register as a
    stall of ≥ 100 ms; a ≥ 1 s one logs ONCE within the rate-limit window."""
    capture.STATUS.pop("loop", None)

    async def go():
        mon = asyncio.ensure_future(capture.loop_monitor(period_s=0.01))
        await asyncio.sleep(0.03)
        time.sleep(0.15)  # the plant
        await asyncio.sleep(0.03)
        capture._STOP.set()
        await mon

    asyncio.run(go())
    rec = capture.STATUS["loop"]
    assert rec["ticks"] >= 2
    assert rec["lag_max_ms"] >= 100, rec
    assert rec["stalls"] >= 1, rec
    assert rec["lag_last_ms"] < 100, "the last tick after the plant was clean"
    assert "event loop stalled" not in caplog.text, "150 ms is counted, not logged"


@pytest.mark.sets_capture_events
def test_LOOP_MONITOR_LOGS_A_SECOND_LONG_STALL_ONCE_PER_WINDOW(_fresh, monkeypatch, caplog):
    monkeypatch.setattr(capture, "_LOOP_LAG_WARN_MS", 100.0)  # make the plant cheap
    capture.STATUS.pop("loop", None)

    async def go():
        mon = asyncio.ensure_future(capture.loop_monitor(period_s=0.01))
        for _ in range(3):
            await asyncio.sleep(0.02)
            time.sleep(0.12)  # three "long" stalls inside one window
        await asyncio.sleep(0.02)
        capture._STOP.set()
        await mon

    with caplog.at_level("WARNING"):
        asyncio.run(go())
    assert capture.STATUS["loop"]["stalls"] >= 3
    assert caplog.text.count("event loop stalled") == 1, "rate-limited: the onset, not one line per stall"


def test_LOOP_MONITOR_IS_A_SUPERVISED_BACKGROUND_TASK():
    src = module_source("capture.py")
    assert '("loop_monitor", loop_monitor)' in src, "registered in _BACKGROUND, so keep_running owns it"


# ══════════════════════════════════════════════════════════════════════════════════════════════
# §L3 — the per-poll tree walks run off the loop
# ══════════════════════════════════════════════════════════════════════════════════════════════


@pytest.mark.sets_capture_events
def test_STORAGE_POLLER_WALKS_THE_NIGHTS_OFF_THE_EVENT_LOOP(_fresh, tmp_path, monkeypatch):
    """`active_nights` is a listdir+getmtime over every file of every night. On a 20-night SD card
    under a concurrent archive copy that is hundreds of ms — on the loop that stamps the ECG."""
    where = {}
    main = threading.current_thread()

    def spy(captures, settle):
        where["thread"] = threading.current_thread()
        return set()

    monkeypatch.setattr(capture.diskguard, "active_nights", spy)
    monkeypatch.setattr(
        capture.diskguard,
        "disk_report",
        lambda root, m: {"low": False, "free_gb": 12.0, "free_pct": 40, "total_gb": 30},
    )
    real = asyncio.sleep

    async def stop_sleep(s):
        capture._STOP.set()
        await real(0)

    monkeypatch.setattr(capture.asyncio, "sleep", stop_sleep)
    asyncio.run(capture.storage_poller({"storage": {"keep_nights": 0, "poll_sec": 1}}, str(tmp_path)))
    assert "thread" in where, "the walk must still RUN"
    assert where["thread"] is not main, "…but not on the loop's thread"


def test_EVERY_PER_POLL_TREE_WALK_IS_TO_THREADED():
    """The other sites are pinned by source shape, and an inline call on any of them is the regression:
    qc_poller's `_current_night`, the archiver's two `pending_nights`, its two `copy_blocked_nights`
    and the stalled-protection scan. Every one is a listdir+getmtime over every night."""
    src = module_source("capture.py")
    assert "await asyncio.to_thread(_current_night, captures, settle)" in src
    assert src.count("await asyncio.to_thread(nightarchive.pending_nights, captures, blocked, ") == 2
    assert src.count("await asyncio.to_thread(diskguard.active_nights, captures, settle)") >= 2
    # the archiver's own two gates read the NARROWER question, and both walk a tree (2026-10-29 row)
    assert src.count("await asyncio.to_thread(nightarchive.copy_blocked_nights, captures, settle)") == 2
    assert "await asyncio.to_thread(nightarchive.stalled_protection, captures, settle)" in src
    # and no poller calls them inline any more
    assert not re.search(r"^\s+(?:protect|current) = (?:diskguard\.active_nights|_current_night)\(", src, re.M)
    assert not re.search(r"for night in nightarchive\.pending_nights\(", src)


def test_note_fsync_clears_pending_keeps_the_max_and_names_the_path_in_its_warning(caplog):
    h = writers._FlushHealth("/tmp/the-file.txt")
    h._fsync_pending = True
    with caplog.at_level("WARNING"):
        h.note_fsync(300.0)
    assert h._fsync_pending is False
    assert "/tmp/the-file.txt: SLOW fsync 300 ms" in caplog.text
    h.note_fsync(10.0)
    assert (h.fsync_max_ms, h.fsync_last_ms) == (300.0, 10.0)
