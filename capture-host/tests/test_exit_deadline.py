# tepna-capture — tests/test_exit_deadline.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The daemon's process ends within a limit after `main()` has returned.

Each stuck case runs in a CHILD process. The defect is that the PROCESS does not end, and no call inside
the test process can show that."""

from __future__ import annotations

import asyncio
import logging
import subprocess
import sys
import threading
import time
from collections.abc import Coroutine
from pathlib import Path

import pytest

HOST = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HOST))

import exit_deadline  # noqa: E402
from _srcscan import module_source  # noqa: E402

_CHILD = """
import asyncio, logging, sys, threading, time
sys.path.insert(0, {host!r})
logging.basicConfig(level="INFO", format="%(message)s")
import exit_deadline

async def stubborn():
    while True:
        try:
            await asyncio.sleep(0.01)
        except asyncio.CancelledError:
            pass

async def main():
{body}
    await asyncio.sleep(0.05)
{end}

exit_deadline.LAST_S = {last}
sys.exit(exit_deadline.run(main, lambda: 7, grace_s=0.5))
"""


def _child(body: str = "    pass", end: str = "", last: float = 15.0) -> tuple[int, str, float]:
    src = _CHILD.format(host=str(HOST), body=body, end=end, last=last)
    t0 = time.monotonic()
    r = subprocess.run([sys.executable, "-B", "-c", src], capture_output=True, text=True, timeout=20)
    return r.returncode, r.stderr, time.monotonic() - t0


def test_a_task_that_never_yields_to_a_cancel_cannot_hold_the_process():
    code, err, _ = _child("    globals()['t'] = asyncio.create_task(stubborn())")
    assert code == 7
    assert "still running 0.5s after the shutdown ended" in err
    assert "Tasks: " in err and "stubborn" in err
    assert "Threads: none." in err


def test_a_worker_thread_that_does_not_return_cannot_hold_the_process():
    code, err, _ = _child("    asyncio.get_running_loop().run_in_executor(None, time.sleep, 60)")
    assert code == 7
    assert "asyncio_0" in err.split("Threads: ")[1]


def test_a_stuck_thread_after_a_crash_still_gives_the_crash_code_and_its_traceback():
    code, err, _ = _child(
        "    threading.Thread(target=time.sleep, args=(60,), name='nas-read').start()",
        end='    raise RuntimeError("config unreadable")',
    )
    assert code == 1, "a crash never reports the code of a clean stop"
    assert "RuntimeError: config unreadable" in err
    assert "Threads: nas-read." in err


def test_a_clean_stop_exits_with_its_own_code_and_says_nothing():
    code, err, _ = _child()
    assert (code, err) == (7, "")


def test_the_daemon_enters_through_the_bounded_run():
    src = module_source("capture.py")
    entry = src[src.index('if __name__ == "__main__":') :]
    assert "exit_deadline.run(main, lambda: _EXIT_CODE[0])" in entry
    assert "asyncio.run(" not in entry


def test_the_whole_stop_fits_inside_the_stop_limit_of_the_unit():
    """Two phases in `main()`, the grace, and the limit of `leave`, which holds the 5 s fsync drain. The unit sets no TimeoutStopSec, so the
    limit is systemd's default of 90 s."""
    import capture

    unit = (HOST / "deploy" / "tepna-capture.service").read_text(encoding="utf-8")
    assert not [ln for ln in unit.splitlines() if ln.startswith("TimeoutStopSec")]
    assert 2 * capture._SHUTDOWN_PHASE_S + exit_deadline.GRACE_S + exit_deadline.LAST_S <= 60
    assert exit_deadline.LAST_S > 5, "a drain that uses its whole 5 s still ends by itself"


# ── the same steps in this process, where the coverage and the order can be read ─────────────────


class _Timer:
    made: list = []

    def __init__(self, seconds, fn, args):
        self.seconds, self.fn, self.args, self.daemon, self.started = seconds, fn, args, False, False
        _Timer.made.append(self)

    def start(self):
        self.started = True


@pytest.fixture
def timers(monkeypatch):
    _Timer.made = []
    monkeypatch.setattr(exit_deadline.threading, "Timer", _Timer)
    return _Timer.made


def test_the_timer_is_armed_once_with_the_code_read_after_main(timers):
    owed = [0]

    async def main():
        assert timers == [], "the limit starts when the shutdown has ended, not when the daemon starts"
        owed[0] = 3

    assert exit_deadline.run(main, lambda: owed[0]) == 3
    t, last = timers
    assert (t.seconds, t.fn, t.args[1:]) == (exit_deadline.GRACE_S, exit_deadline.leave, (3, exit_deadline.GRACE_S))
    assert (last.seconds, last.fn, last.args) == (
        exit_deadline.GRACE_S + exit_deadline.LAST_S,
        exit_deadline.end_now,
        (3,),
    )
    for each in timers:
        assert each.daemon and each.started, "a timer that is not a daemon thread would hold a clean exit itself"


def test_a_crash_arms_the_timer_with_code_1_and_propagates(timers):
    async def main():
        raise ValueError("x")

    with pytest.raises(ValueError, match="x"):
        exit_deadline.run(main, lambda: 0, grace_s=2.0)
    t, last = timers
    assert last.args == (1,)
    assert (t.seconds, t.args[1:]) == (2.0, (1, 2.0))


def test_leave_names_both_kinds_then_drains_then_ends(monkeypatch, caplog):
    order = []
    monkeypatch.setattr(exit_deadline.writers, "_drain_fsync", lambda: order.append("fsync"))
    monkeypatch.setattr(exit_deadline.logging, "shutdown", lambda: order.append("log"))
    monkeypatch.setattr(exit_deadline.os, "_exit", lambda code: order.append(code))
    gate = threading.Event()
    held = threading.Thread(target=gate.wait, name="held-thread")
    quiet = threading.Thread(target=gate.wait, name="daemon-thread", daemon=True)
    held.start()
    quiet.start()

    async def waiting():
        await asyncio.sleep(3600)

    async def go():
        t = asyncio.ensure_future(waiting())
        await asyncio.sleep(0)
        exit_deadline.leave(asyncio.get_running_loop(), 5, 15.0)
        t.cancel()

    try:
        with caplog.at_level(logging.ERROR):
            asyncio.run(go())
    finally:
        gate.set()
        held.join()
        quiet.join()
    assert order == ["fsync", "log", 5]
    (msg,) = [r.getMessage() for r in caplog.records]
    assert "still running 15s after" in msg and "waiting" in msg and "held-thread" in msg
    assert "daemon-thread" not in msg and "MainThread" not in msg


def test_leave_says_none_when_nothing_is_left(monkeypatch, caplog):
    monkeypatch.setattr(exit_deadline.writers, "_OPEN_WRITERS", {})
    monkeypatch.setattr(exit_deadline, "_stuck_threads", lambda: [])
    monkeypatch.setattr(exit_deadline.writers, "_drain_fsync", lambda: None)
    monkeypatch.setattr(exit_deadline.logging, "shutdown", lambda: None)
    monkeypatch.setattr(exit_deadline.os, "_exit", lambda code: None)
    loop = asyncio.new_event_loop()
    try:
        with caplog.at_level(logging.ERROR):
            exit_deadline.leave(loop, 0, 1.0)
    finally:
        loop.close()
    assert caplog.records[0].getMessage() == (
        "exit: still running 1s after the shutdown ended, so the process ends now. Tasks: none. Threads: none. "
        "Open files, which lose their buffered rows and their close lines: none."
    )


def test_leave_lists_each_name_and_a_coroutine_with_no_name_gives_its_task_name(monkeypatch, caplog):
    """`get_coro()` may be any object with the coroutine methods, and such an object has no `__qualname__`."""

    class Bare(Coroutine):
        def send(self, _value):
            raise StopIteration

        def throw(self, *_exc):
            raise StopIteration

        def __await__(self):
            return iter(())

    monkeypatch.setattr(exit_deadline, "_stuck_threads", lambda: ["a", "b"])
    # Board #19035: the exit drops what these files still hold in memory, and it named none of them.
    monkeypatch.setattr(exit_deadline.writers, "_OPEN_WRITERS", {2: "/night/b_PPG.txt", 1: "/night/a_ECG.txt"})
    monkeypatch.setattr(exit_deadline.writers, "_drain_fsync", lambda: None)
    monkeypatch.setattr(exit_deadline.logging, "shutdown", lambda: None)
    monkeypatch.setattr(exit_deadline.os, "_exit", lambda code: None)

    async def go():
        loop = asyncio.get_running_loop()
        tasks = [asyncio.Task(Bare(), loop=loop, name=n) for n in ("second", "first")]
        monkeypatch.setattr(exit_deadline.asyncio, "all_tasks", lambda _loop: tasks)
        exit_deadline.leave(loop, 0, 1.0)
        monkeypatch.undo()
        await asyncio.gather(*tasks)

    with caplog.at_level(logging.ERROR):
        asyncio.run(go())
    assert (
        caplog.records[0]
        .getMessage()
        .endswith(
            "Tasks: first, second. Threads: a, b. "
            "Open files, which lose their buffered rows and their close lines: a_ECG.txt, b_PPG.txt."
        )
    )


def test_an_error_while_naming_the_tasks_does_not_save_the_process(monkeypatch):
    """The timer thread is the last bound. If it raised before the exit, the process would stay."""
    ended = []

    def broken(_loop):
        raise RuntimeError("Set changed size during iteration")

    monkeypatch.setattr(exit_deadline, "_stuck_tasks", broken)
    monkeypatch.setattr(exit_deadline.os, "_exit", ended.append)
    loop = asyncio.new_event_loop()
    try:
        with pytest.raises(RuntimeError, match="changed size"):
            exit_deadline.leave(loop, 4, 1.0)
    finally:
        loop.close()
    assert ended == [4]


# ── the limit of the last step itself ────────────────────────────────────────────────────────────


def test_a_thread_that_holds_the_log_lock_cannot_hold_the_process():
    """`leave` names what is stuck through `logging`, and a stuck thread can hold the lock of the handler."""
    code, err, took = _child(
        """
    def hold():
        logging.getLogger().handlers[0].acquire()
        time.sleep(60)
    threading.Thread(target=hold, daemon=True).start()
    globals()['t'] = asyncio.create_task(stubborn())""",
        last=0.5,
    )
    assert code == 7
    assert "still running" not in err, "the log line never got the lock"
    assert "exit: the last log line or fsync did not return, so the process ends without them\n" in err
    assert took < 15


def test_a_full_pipe_behind_the_log_cannot_hold_the_process():
    """Nobody reads fd 2, so the log line of `leave` blocks in `write`, and one more write there may not."""
    body = """
    import os
    os.set_blocking(2, False)
    try:
        while True:
            os.write(2, b"x" * 4096)
    except BlockingIOError:
        os.set_blocking(2, True)
    globals()['t'] = asyncio.create_task(stubborn())"""
    src = _CHILD.format(host=str(HOST), body=body, end="", last=0.5)
    kid = subprocess.Popen([sys.executable, "-B", "-c", src], stderr=subprocess.PIPE)
    try:
        assert kid.wait(timeout=15) == 7
    finally:
        kid.kill()
        kid.communicate()


@pytest.mark.parametrize("fails", [None, "set_blocking", "write"])
def test_the_last_step_makes_the_write_non_blocking_first_and_always_exits(monkeypatch, fails):
    did = []

    def step(name):
        def call(*args):
            did.append((name, *args))
            if name == fails:
                raise OSError(name)

        return call

    for name in ("set_blocking", "write", "_exit"):
        monkeypatch.setattr(exit_deadline.os, name, step(name))
    exit_deadline.end_now(4)
    line = b"exit: the last log line or fsync did not return, so the process ends without them\n"
    want = [("set_blocking", 2, False), ("write", 2, line), ("_exit", 4)]
    monkeypatch.undo()
    assert did == ([want[0], want[2]] if fails == "set_blocking" else want)
