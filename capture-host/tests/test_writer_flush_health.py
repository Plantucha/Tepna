# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""A SWALLOWED FLUSH IS SILENT DATA LOSS, AND THESE WRITERS SWALLOWED SIXTEEN OF THEM.

`storage_poller` already watches free space and alerts on it, so the surface these tests defend is
the one it CANNOT see: every write failure that never moves the free-space number — EIO on a failing
drive, EROFS after a read-only remount, a quota. At the writer they are indistinguishable from
success, and the night reads as complete while its tail is missing.
"""

import errno
import os
import types

import pytest

import writers


class _FailingFH:
    """A handle whose flush fails on demand, the way a full or dying disk does."""

    def __init__(self, err=errno.ENOSPC):
        self.err, self.failing, self.closed = err, True, False

    def flush(self):
        if self.failing:
            raise OSError(self.err, os.strerror(self.err))

    def fileno(self):
        return 0

    def close(self):
        self.closed = True


def _writer(tmp_path, fsync=False):
    w = writers.StreamWriter(str(tmp_path / "s.csv"), "hr", fsync=fsync)
    w._fh = _FailingFH()
    w._rr_fh = None
    return w


def test_A_FAILING_FLUSH_IS_COUNTED_AND_NAMED_BY_SYMBOLIC_ERRNO(tmp_path, caplog):
    """ENOSPC, EIO and EROFS want three different responses at 3am — free space, get the data off a
    dying drive, fix the mount. A count cannot tell them apart, so the errno must be in the line."""
    w = _writer(tmp_path)
    with caplog.at_level("WARNING"):
        w.flush()
    assert w.flush_failures == 1
    assert "ENOSPC" in caplog.text
    assert "may NOT be on disk" in caplog.text
    w.close()  # a sample writer left open leaks the process-global counter


def test_IT_LOGS_ON_THE_TRANSITION_NOT_ON_EVERY_FAILURE(tmp_path, caplog):
    """Whatever breaks a write stays broken, so a per-failure line runs to tens of thousands over a
    night. The objection is not volume: it is that the second identical line carries nothing the
    first did not, while BURYING the first — the only one that says when it started."""
    w = _writer(tmp_path)
    with caplog.at_level("WARNING"):
        for _ in range(500):
            w.flush()
    assert w.flush_failures == 500, "every failure must still be COUNTED"
    assert caplog.text.count("WRITE FAILED") == 1, "only the onset should be logged"
    w.close()  # a sample writer left open leaks the process-global counter


def test_RECOVERY_IS_REPORTED_ONCE_WITH_THE_DAMAGE_COUNT(tmp_path, caplog):
    w = _writer(tmp_path)
    for _ in range(7):
        w.flush()
    w._fh.failing = False
    with caplog.at_level("INFO"):
        w.flush()
        w.flush()
    assert caplog.text.count("writing again") == 1
    assert "after 7 failed flush(es)" in caplog.text
    w.close()  # a sample writer left open leaks the process-global counter


def test_CLOSE_MUST_NOT_CLAIM_RECOVERY_ITS_OWN_FLUSH_DID_NOT_EARN(tmp_path, caplog):
    """🔴 THE SUBTLE ONE. `close()` runs `flush()` inside its own `try`. If `close` also reported
    success, a close that merely managed to shut a handle would clear the failing state its own
    flush had just set — announcing "writing again" about a file whose tail never landed. The
    recovery claim belongs to the operation that actually writes."""
    w = _writer(tmp_path)
    w.flush()
    assert w.flush_failures == 1
    with caplog.at_level("INFO"):
        w.close()
    assert "writing again" not in caplog.text
    assert w._health._failing is True, "close cleared a failing state it did not earn"


def test_A_HEALTHY_WRITER_SAYS_NOTHING_AND_COUNTS_NOTHING(tmp_path, caplog):
    """The control. Without it every assertion above passes on a logger that never fires."""
    w = writers.StreamWriter(str(tmp_path / "ok.csv"), "hr", fsync=False)
    with caplog.at_level("INFO"):
        w.flush()
        w.flush()
        w.close()
    assert w.flush_failures == 0
    assert "WRITE FAILED" not in caplog.text and "writing again" not in caplog.text


def test_A_CLOSED_HANDLE_REPORTS_ITS_TYPE_NOT_A_BOGUS_ERRNO(tmp_path, caplog):
    """`ValueError: I/O operation on closed file` carries no errno. Reporting `errno None` would be
    a fabricated detail; the type name is the honest answer."""
    assert writers._write_error_name(ValueError("closed")) == "ValueError"
    assert writers._write_error_name(OSError(errno.EROFS, "ro")) == "EROFS"
    # an errno with no symbolic name must not crash or silently vanish
    assert "12345" in writers._write_error_name(OSError(12345, "?"))


@pytest.mark.parametrize("cls", [c for c in dir(writers) if c.endswith("Writer")])
def test_EVERY_WRITER_REPORTS_ITS_OWN_FAILURES_NOT_JUST_THE_ONE_I_TESTED(cls, tmp_path, caplog):
    """Sixteen swallows across EIGHT classes, byte-identical and copy-pasted. Fixing the one that has
    a test and leaving seven is exactly how this comes back.

    ⚠️ This DRIVES each class's flush and close rather than asserting the attribute exists. An
    `hasattr` check passes on all eight while seven of the sixteen call sites are still swallowing —
    the property is inherited-looking boilerplate, the call sites are the thing that can be wrong."""
    w = getattr(writers, cls)(str(tmp_path / f"{cls}.csv"), *(["hr"] if cls == "StreamWriter" else []), fsync=False)
    w._fh = _FailingFH(errno.EIO)
    if getattr(w, "_rr_fh", None) is not None:
        w._rr_fh = _FailingFH(errno.EIO)

    with caplog.at_level("WARNING"):
        w.flush()
    assert w.flush_failures == 1, f"{cls}.flush swallowed without counting"
    assert "EIO" in caplog.text, f"{cls}.flush swallowed without saying so"

    # ...the recovery leg, which is a THIRD distinct site per class. Without it the failing state
    # would never clear for seven of the eight, and nothing would say so.
    w._fh.failing = False
    if getattr(w, "_rr_fh", None) is not None:
        w._rr_fh.failing = False
    with caplog.at_level("INFO"):
        w.flush()
    assert "writing again" in caplog.text, f"{cls}.flush never reported recovery"

    # ...and close's own handler, which is a SEPARATE swallow in every one of these classes
    w._fh.close = lambda: (_ for _ in ()).throw(OSError(errno.EIO, "gone"))
    w.close()
    assert w.flush_failures >= 2, f"{cls}.close swallowed its own failure"


def test_every_writer_a_runner_opens_is_also_closed():
    """A writer opened and never closed loses the same tail a swallowed flush does — and this file
    already exists because that loss is invisible.

    `close()` is what forces the buffered remainder to the OS and what triggers the empty-file
    cleanup, so an unclosed writer does not error, does not warn, and does not lose the file: it
    loses the UNFLUSHED TAIL of every session, header and nearly all rows present. That is the same
    "night reads as complete while its tail is missing" failure this module defends against, reached
    by a different route — a missed registry entry rather than a swallowed errno.

    Measured 2026-09-06: `plethawr` was added to every path that writes rows and omitted from the one
    tuple that closes them. It surfaced only because a fast test never reaches a flush interval, so
    the file came out EMPTY; on the box it would have come out SHORT, and nothing checks length.

    AST, not a regex over the source. `find_unwired.py`'s header records two regex drafts that
    produced "confident nonsense", and `test_deploy_sync_apps.py` states the preference outright — a
    text scan for `for _w in (...)` also breaks the day someone closes through a list or a `finally`.

    🔴 THIS GATE SAW 4 OF 13 WRITERS UNTIL 2026-09-18, and its own scoping sentence was the reason
    nobody noticed: it read "scoped to EVERY function that constructs a StreamWriter … so the next
    runner to grow a writer is covered without anyone remembering this test exists". True of
    `StreamWriter` and false of the intent, three independent ways — each measured, none live (every
    writer WAS closed; the blind spot was latent, which is exactly how it survived):

      1 · ONE CLASS, HARDCODED. `writers` exports **8** writer classes and this recognised one. The
          other 7 have 9 construction sites in `capture.py`. Note the asymmetry it created: the WRITE
          side (`_FlushHealth.put`) discovers classes with `dir(writers)` precisely "so a ninth cannot
          dodge the gate", while the CLOSE side named one. Same module, same risk, opposite methods.
      2 · A FACTORY. `run_polar` builds `hr_writer = w("hr")` through a local helper that returns a
          `StreamWriter`, so the binding is a call to `w`, not to a class.
      3 · A NON-LITERAL SWEEP. `run_polar` closes via
          `for wr in list(writers.values()) + ([hr_writer] if hr_writer else [])` — a BinOp over a
          dict's values. Only a literal tuple/list was recognised, so this whole runner's close
          discipline was invisible.

    2 and 3 CANCELLED, which is why nothing ever reddened: `run_polar`'s writers were invisibly opened
    AND invisibly closed. That cancellation is luck, not design — visible-open plus invisible-close is
    a false POSITIVE, and invisible-open plus never-closed is the false NEGATIVE this gate exists to
    prevent. So the three fixes had to land together: resolving the factory alone would have made
    `hr_writer` visible as opened while its sweep-close stayed invisible, reddening correct code.

    The class list is now DERIVED from the `writers` module, so a ninth class cannot dodge this gate
    either, and the assertion publishes its population rather than asserting a floor — `checked > 0`
    cannot notice coverage falling from 13 to 4."""
    import ast
    import inspect

    import writers as _writers_mod

    from tests._srcscan import module_source

    tree = ast.parse(module_source("capture.py"))

    # DERIVED, never hardcoded — the write side's own rule (`dir(writers)`), applied to the close side.
    WRITER_CLASSES = {n for n, o in vars(_writers_mod).items() if inspect.isclass(o) and n.endswith("Writer")}
    assert len(WRITER_CLASSES) >= 8, f"writer-class discovery collapsed: {sorted(WRITER_CLASSES)}"

    def _is_writer_call(v, factories):
        return (
            isinstance(v, ast.Call)
            and isinstance(v.func, ast.Name)
            and (v.func.id in WRITER_CLASSES or v.func.id in factories)
        )

    def _factories(node):
        """Local helpers that RETURN a writer — `def w(stream): return StreamWriter(...)`. Without this
        a runner can open every writer through one helper and be scored as opening none."""
        out = set()
        for n in ast.walk(node):
            if not isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            for r in ast.walk(n):
                if (
                    isinstance(r, ast.Return)
                    and isinstance(r.value, ast.Call)
                    and isinstance(r.value.func, ast.Name)
                    and r.value.func.id in WRITER_CLASSES
                ):
                    out.add(n.name)
        return out

    def _values(assign):
        return [assign.value.body, assign.value.orelse] if isinstance(assign.value, ast.IfExp) else [assign.value]

    def _opened(node, factories):
        """Names bound to a writer — plain, gated as `x = (W(...) if cond else None)`, or via a factory."""
        out = set()
        for n in ast.walk(node):
            if isinstance(n, ast.Assign):
                for v in _values(n):
                    if _is_writer_call(v, factories):
                        out.update(t.id for t in n.targets if isinstance(t, ast.Name))
        return out

    def _registered(node, factories):
        """container name -> writers put INTO it: `c[k] = W(...)` or `c.append(W(...))`. A sweep over the
        container then accounts for all of them, which is how `run_polar`'s dict of writers is closed."""
        out: dict[str, set] = {}
        for n in ast.walk(node):
            if isinstance(n, ast.Assign):
                for v in _values(n):
                    if not _is_writer_call(v, factories):
                        continue
                    for t in n.targets:
                        if isinstance(t, ast.Subscript) and isinstance(t.value, ast.Name):
                            out.setdefault(t.value.id, set()).add(ast.unparse(t))
            if (
                isinstance(n, ast.Call)
                and isinstance(n.func, ast.Attribute)
                and n.func.attr == "append"
                and isinstance(n.func.value, ast.Name)
                and n.args
                and _is_writer_call(n.args[0], factories)
            ):
                out.setdefault(n.func.value.id, set()).add(ast.unparse(n.args[0]))
        return out

    def _closed_names(node):
        """Names this function closes: `x.close()` directly, or membership in ANY iterable swept by a
        loop whose body closes the loop variable. A literal tuple/list contributes its own elements; a
        computed iterable (`list(d.values()) + [x]`) contributes every Name mentioned in it, so both the
        container and a conditionally-appended writer are credited."""
        out = set()
        for n in ast.walk(node):
            if (
                isinstance(n, ast.Call)
                and isinstance(n.func, ast.Attribute)
                and n.func.attr == "close"
                and isinstance(n.func.value, ast.Name)
            ):
                out.add(n.func.value.id)
            if isinstance(n, ast.For) and isinstance(n.target, ast.Name):
                closes_var = any(
                    isinstance(c, ast.Call)
                    and isinstance(c.func, ast.Attribute)
                    and c.func.attr == "close"
                    and isinstance(c.func.value, ast.Name)
                    and c.func.value.id == n.target.id
                    for c in ast.walk(n)
                )
                if not closes_var:
                    continue
                if isinstance(n.iter, (ast.Tuple, ast.List)):
                    out.update(e.id for e in n.iter.elts if isinstance(e, ast.Name))
                else:
                    out.update(x.id for x in ast.walk(n.iter) if isinstance(x, ast.Name))
        return out

    checked, per_class = 0, {}
    for fn in ast.walk(tree):
        if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        factories = _factories(fn)
        opened = _opened(fn, factories)
        if not opened:
            continue
        closed = _closed_names(fn)
        # A writer registered into a container that IS swept is closed through it.
        for container, members in _registered(fn, factories).items():
            if container in closed:
                closed |= {m for m in members}
        checked += len(opened)
        per_class[fn.name] = len(opened)
        missing = sorted(opened - closed)
        assert not missing, (
            f"{fn.name}() opens {missing} but never closes them — every session would lose its "
            f"unflushed tail and leave empty files behind, silently"
        )
    # PUBLISH THE POPULATION, do not assert a floor. `checked > 0` passed while coverage was 4 of 13,
    # so a floor is precisely the shape that could not see this gate go blind.
    assert checked >= 13, (
        f"writer-close coverage FELL to {checked} (was 13 across {len(per_class)} functions on "
        f"2026-09-18) — a drop means the scan stopped seeing writers, not that writers stopped "
        f"existing. Per function: {per_class}"
    )


# ── A BARRIER THE DISK REFUSED ────────────────────────────────────────────────────────────────────────
# `flush` succeeds into the page cache, and the disk refuses the pages later. The system reports that on
# ONE `fsync` per open file, and the worker threw it away.


@pytest.fixture
def barriers(monkeypatch):
    """Hold each barrier until the test runs it. `held` is the queue: (dup, health) in the order asked."""
    held = []
    monkeypatch.setattr(writers, "_submit_fsync", lambda dup, health: held.append((dup, health)))
    yield held
    for dup, _health in held:
        os.close(dup)


def _file(tmp_path, name="f.txt"):
    return open(tmp_path / name, "w"), writers._FlushHealth(str(tmp_path / name))


def _raises(num):
    def fsync(_fd):
        raise OSError(num, os.strerror(num))

    return fsync


def test_a_failed_barrier_is_counted_and_no_good_flush_clears_it(tmp_path, monkeypatch, caplog, barriers):
    fh, h = _file(tmp_path)
    monkeypatch.setattr(writers.os, "fsync", _raises(errno.EIO))
    with caplog.at_level("INFO"):
        for _ in range(3):
            h.fsync(fh)
            writers._do_fsync(*barriers.pop())
            h.ok()  # what `flush` says a moment later: the page cache took the rows
    assert h.fsync_failures == 3 and h.failures == 0
    assert [r.getMessage() for r in caplog.records] == [
        f"{tmp_path / 'f.txt'}: DISK BARRIER FAILED (EIO) — rows of this file may NOT be on disk, and the "
        "system reports such an error one time only"
    ], "one line for the file, with the errno, and no line that says `writing again`"
    assert h.fsync_last_ms is None and h.fsync_max_ms is None, "a refusal is not a fast barrier"
    assert h._fsync_pending is False
    fh.close()


def test_a_failed_barrier_keeps_the_time_of_the_good_one_before_it(tmp_path, monkeypatch, barriers):
    fh, h = _file(tmp_path)
    h.note_fsync(12.0)
    monkeypatch.setattr(writers.os, "fsync", _raises(errno.ENOSPC))
    h.fsync(fh)
    writers._do_fsync(*barriers.pop())
    assert (h.fsync_last_ms, h.fsync_max_ms, h.fsync_failures) == (12.0, 12.0, 1)
    fh.close()


def test_a_closed_descriptor_stays_quiet_and_still_ends_its_barrier(tmp_path, monkeypatch, caplog, barriers):
    """`EBADF` alone: no file was there to sync. It is not a time either."""
    fh, h = _file(tmp_path)
    monkeypatch.setattr(writers.os, "fsync", _raises(errno.EBADF))
    h.fsync(fh)
    writers._do_fsync(*barriers.pop())
    assert h.fsync_failures == 0 and caplog.records == [] and h.fsync_last_ms is None
    assert h._fsync_pending is False, "the next flush can ask again"
    fh.close()


def test_a_barrier_that_could_not_start_is_a_failed_one(tmp_path, monkeypatch, caplog, barriers):
    """No free descriptor (`EMFILE`) means that no barrier ran. A closed handle is the quiet case."""
    fh, h = _file(tmp_path)
    with monkeypatch.context() as m:
        m.setattr(writers.os, "dup", _raises(errno.EMFILE))
        h.fsync(fh)
    assert h.fsync_failures == 1 and "DISK BARRIER FAILED (EMFILE)" in caplog.text
    assert barriers == [] and h._fsync_pending is False
    h.fsync(fh)
    assert len(barriers) == 1, "the next flush starts one"
    fh.close()
    h2 = writers._FlushHealth("closed")
    h2.fsync(fh)
    assert h2.fsync_failures == 0 and len(barriers) == 1


def test_the_worker_publishes_the_time_of_a_good_barrier_and_no_failure(tmp_path, barriers):
    fh, h = _file(tmp_path)
    h.fsync(fh)
    writers._do_fsync(*barriers.pop())
    assert h.fsync_failures == 0 and h.fsync_last_ms is not None and h.fsync_max_ms == h.fsync_last_ms
    fh.close()


# ── TWO FILES, AND A REQUEST THAT ARRIVES WHILE A BARRIER RUNS ────────────────────────────────────────


def _target(dup):
    return os.readlink(f"/proc/self/fd/{dup}")


def test_the_RR_file_gets_its_own_barrier(tmp_path, barriers):
    """The HR and the RR file shared one flag. The HR request took it, so the RR request returned at
    once, on each flush of the night: the RR file never had a barrier."""
    p = tmp_path / "Polar_H10_X_20260719000000_HR.txt"
    w = writers.StreamWriter(str(p), "hr", flush_interval=1e9)
    w.flush()
    assert [os.path.basename(_target(d)) for d, _h in barriers] == [p.name, p.name.replace("_HR.", "_RR.")]
    (_, hr), (_, rr) = barriers
    assert w.fsync_max_ms is None and w.fsync_failures == 0
    hr.note_fsync(3.0)
    assert w.fsync_max_ms == 3.0, "one file timed, the other not yet"
    rr.note_fsync(9.0)
    assert w.fsync_max_ms == 9.0
    rr.note_fsync_failed(OSError(errno.EIO, "x"))
    assert w.fsync_failures == 1
    hr.note_fsync_failed(OSError(errno.EIO, "x"))
    assert w.fsync_failures == 2, "the count is over both files"
    assert rr.path.endswith("_RR.txt"), "the line in the log names the RR file"
    w._fsync = False
    n = len(barriers)
    w.close()
    assert len(barriers) == n, "a writer without a barrier asks for none, on either file"


def test_a_stream_with_one_file_has_one_barrier_state(tmp_path, barriers):
    w = writers.StreamWriter(str(tmp_path / "x_ECG.txt"), "ecg", flush_interval=1e9)
    w.flush()
    assert len(barriers) == 1
    barriers[0][1].note_fsync_failed(OSError(errno.EIO, "x"))
    assert w.fsync_failures == 1 and w.fsync_max_ms is None
    w.close()


def test_requests_during_a_barrier_start_ONE_more_after_it(tmp_path, monkeypatch, barriers):
    fh, h = _file(tmp_path)
    real, dups = os.dup, []
    monkeypatch.setattr(writers.os, "dup", lambda fd: dups.append(real(fd)) or dups[-1])
    h.fsync(fh)
    for _ in range(5):
        h.fsync(fh)
    assert len(barriers) == 1, "nothing is on the queue twice"
    assert len(dups) == 2, "one descriptor for the barrier that runs and one for the next, never one per flush"
    writers._do_fsync(*barriers.pop())
    assert len(barriers) == 1 and h._fsync_pending is True, "and one follows, not five"
    writers._do_fsync(*barriers.pop())
    assert barriers == [] and h._fsync_pending is False
    fh.close()


def test_a_close_during_a_barrier_still_syncs_the_tail(tmp_path, barriers):
    """The last flush of a file. No later flush comes to cover its rows, so the request may not be lost.
    The barrier runs on a descriptor of its own, after the writer closed the file."""
    p = tmp_path / "x_ECG.txt"
    w = writers.StreamWriter(str(p), "ecg", flush_interval=1e9)
    w.flush()
    (first,) = barriers
    barriers.clear()
    w.close()
    assert barriers == []
    writers._do_fsync(*first)
    ((dup, health),) = barriers
    assert _target(dup) == str(p) and health is w._health
    writers._do_fsync(*barriers.pop())
    assert w._health.fsync_failures == 0 and w._health._fsync_pending is False


def test_the_worker_runs_what_a_barrier_put_behind_the_sentinel(tmp_path, monkeypatch):
    """At exit the sentinel is on the queue before the last barrier ends. The barrier that follows it
    lands behind the sentinel, and it holds the tail of the night."""
    q = writers._queue.Queue()
    monkeypatch.setattr(writers, "_FSYNC_Q", q)
    monkeypatch.setattr(writers, "_submit_fsync", lambda dup, health: q.put((dup, health)))
    synced = []
    monkeypatch.setattr(writers.os, "fsync", lambda fd: synced.append(_target(fd)))
    (a, ha), (b, hb) = _file(tmp_path, "a"), _file(tmp_path, "b")
    ha.fsync(a)
    ha.fsync(a)
    hb.fsync(b)
    q.put(None)
    q.put(None)  # a second drain, after the first one timed out
    writers._fsync_worker()
    assert [os.path.basename(p) for p in synced] == ["a", "b", "a"]
    assert q.empty() and not ha._fsync_pending and not hb._fsync_pending
    a.close()
    b.close()


def _counted(flush=0, lost=0, slowest=None, fsync=0):
    return types.SimpleNamespace(flush_failures=flush, rows_lost=lost, fsync_max_ms=slowest, fsync_failures=fsync)


def test_the_write_health_of_a_device_is_the_sum_of_its_files_and_the_slowest_barrier():
    files = [_counted(1, 20, 3.0, 5), None, _counted(2, 30, 9.0, 6), _counted(4, 40, None, 7)]
    want = {"flush_failures": 7, "rows_lost": 90, "fsync_max_ms": 9.0, "fsync_failures": 18}
    assert writers.writer_health(files) == want
    assert writers.writer_health(f for f in files) == want, "a generator is read one time"


def test_a_device_with_no_timed_barrier_has_no_slowest_one_and_a_device_with_no_file_has_no_count():
    assert writers.writer_health([_counted(), _counted()]) == {
        "flush_failures": 0,
        "rows_lost": 0,
        "fsync_max_ms": None,
        "fsync_failures": 0,
    }, "zero is a measured count; no barrier completed, so no time"
    for none_open in ([], [None, None]):
        assert set(writers.writer_health(none_open).values()) == {None}, none_open
        assert set(writers.writer_health(none_open)) == {
            "flush_failures",
            "rows_lost",
            "fsync_max_ms",
            "fsync_failures",
        }


@pytest.mark.parametrize(
    "make",
    [
        lambda d: writers.OxyFrameLogWriter(str(d / "X_OXYFRAME.csv")),
        lambda d: writers.RingClockLogWriter(str(d / "X_RTC.csv")),
        lambda d: writers.PmdArrivalLogWriter(str(d / "X_PMDARRIVAL.csv")),
    ],
    ids=["oxyframe", "ringclock", "arrival"],
)
def test_each_sidecar_of_a_link_counts_its_failed_barriers(tmp_path, make):
    w = make(tmp_path)
    try:
        assert w.fsync_failures == 0
        w._health.fsync_failures = 3
        assert w.fsync_failures == 3
        assert writers.writer_health([w])["fsync_failures"] == 3
    finally:
        w.close()
