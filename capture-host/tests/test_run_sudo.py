# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
"""At a time limit `sudo` gets SIGTERM before SIGKILL, or the root command below it goes on.

Row `2026-12-24-two-callers-kill-sudo-only-at-a-timeout`. A shell stands in for `sudo`: no test here
starts the real one."""

import logging
import os
import subprocess
import sys
import time

import cpap_harvest
import daemon_control
import proc_util
import pytest

# The stand-in passes SIGTERM on to its child, as `sudo` does, and the child writes the signal down.
RELAY = """
import signal, subprocess, sys, time
child = subprocess.Popen([sys.executable, "-c", '''
import pathlib, signal, sys, time
def stop(*_):
    pathlib.Path(sys.argv[1], "stopped").write_text("TERM")
    sys.exit(0)
signal.signal(signal.SIGTERM, stop)
pathlib.Path(sys.argv[1], "ready").write_text("")
time.sleep(30)
''', sys.argv[1]])
signal.signal(signal.SIGTERM, lambda *_: (child.terminate(), child.wait(), sys.exit(143)))
time.sleep(30)
"""


def _when(path, limit_s=8.0):
    end = time.monotonic() + limit_s
    while not path.exists() and time.monotonic() < end:
        time.sleep(0.02)
    return path.exists()


class _AfterReady(subprocess.Popen):
    """The time limit of the call starts when the command below is up, so a slow host reads the same."""

    ready = None

    def communicate(self, input=None, timeout=None):
        assert timeout is not None and _when(self.ready)  # with no limit the test would wait for the command
        return super().communicate(input, timeout)


def test_the_time_limit_stops_the_command_below_sudo(tmp_path, monkeypatch):
    monkeypatch.setattr(_AfterReady, "ready", tmp_path / "ready")
    monkeypatch.setattr(proc_util.subprocess, "Popen", _AfterReady)
    monkeypatch.setattr(proc_util, "_GROUP_GRACE_S", 10.0)
    with pytest.raises(subprocess.TimeoutExpired) as e:
        proc_util.run_sudo([sys.executable, "-c", RELAY, str(tmp_path)], text=True, timeout=0.05)
    assert e.value.timeout == 0.05
    assert (tmp_path / "stopped").read_text() == "TERM"


@pytest.fixture
def child(monkeypatch):
    """The last child that `run_sudo` started, so a test can ask if it is gone."""
    made = []

    class Kept(subprocess.Popen):
        def __init__(self, *a, **k):
            super().__init__(*a, **k)
            made.append(self)

        def communicate(self, input=None, timeout=None):
            assert timeout is not None, "with no limit the test would wait for a command that never ends"
            return super().communicate(input, timeout)

    monkeypatch.setattr(proc_util.subprocess, "Popen", Kept)
    return made


def test_a_command_that_ignores_the_stop_gets_the_kill(child, monkeypatch, caplog):
    monkeypatch.setattr(proc_util, "_GROUP_GRACE_S", 0.2)
    with caplog.at_level(logging.WARNING, logger="tepna-capture"), pytest.raises(subprocess.TimeoutExpired):
        proc_util.run_sudo(["sh", "-c", "trap '' TERM; while :; do sleep 0.05; done"], timeout=0.3)
    assert child[0].returncode == -9
    assert caplog.messages == [f"[PROC] pid {child[0].pid} did not stop on SIGTERM"]


def test_a_command_that_the_kill_does_not_end_is_named_and_the_call_returns(monkeypatch, caplog):
    sent = []

    class Stuck:
        pid = 4242

        def terminate(self):
            sent.append("TERM")
            raise PermissionError("the command is root now")

        def kill(self):
            sent.append("KILL")

        def wait(self, limit):
            sent.append(limit)
            raise subprocess.TimeoutExpired("x", limit)

    with caplog.at_level(logging.WARNING, logger="tepna-capture"):
        proc_util._stop_then_kill(Stuck())
    assert sent == ["TERM", proc_util._GROUP_GRACE_S, "KILL", proc_util._REAP_S]
    assert [m.rsplit(" ", 1)[1] for m in caplog.messages] == ["SIGTERM", "SIGKILL"]


def test_a_pipe_that_a_left_command_holds_does_not_hold_the_caller(child):
    t0 = time.monotonic()
    with pytest.raises(subprocess.TimeoutExpired):
        proc_util.run_sudo(["sh", "-c", "sleep 6 & echo x; wait"], timeout=0.3)
    assert time.monotonic() - t0 < 5
    assert child[0].stdout.closed and child[0].stderr.closed


def test_a_good_run_gives_what_subprocess_run_gives():
    argv = ["sh", "-c", "cat; echo err >&2; exit 3"]
    got = proc_util.run_sudo(argv, text=True, timeout=20, input="a line\n")
    assert (got.args, got.returncode, got.stdout, got.stderr) == (argv, 3, "a line\n", "err\n")
    with pytest.raises(FileNotFoundError):
        proc_util.run_sudo([os.path.join(os.sep, "nonexistent", "sudo")], timeout=1)


def test_without_input_the_command_gets_the_stdin_of_the_caller(child):
    proc_util.run_sudo(["true"], timeout=20)
    assert child[0].stdin is None


def test_a_pipe_that_refuses_its_close_does_not_hide_the_result(monkeypatch):
    """A command can end before it read its input. The close of that pipe then gives an error."""
    closed = []

    class Broken:
        def close(self):
            closed.append(1)
            raise BrokenPipeError("the reader is gone")

    class Early(subprocess.Popen):
        def communicate(self, input=None, timeout=None):
            got = super().communicate(input, timeout)
            self.stdin = Broken()
            return got

    monkeypatch.setattr(proc_util.subprocess, "Popen", Early)
    assert proc_util.run_sudo(["true"], timeout=20).returncode == 0
    assert closed == [1]


# ── the callers ───────────────────────────────────────────────────────────────────────────────────


@pytest.fixture
def roads(monkeypatch):
    seen = []

    def road(name):
        def run(argv, **kw):
            seen.append((name, argv[0], kw))
            return subprocess.CompletedProcess(argv, 0, "ok", "")

        return run

    monkeypatch.setattr(subprocess, "run", road("run"))
    monkeypatch.setattr(proc_util, "run_sudo", road("run_sudo"))
    return seen


def test_cpap_harvest_uses_the_soft_stop_for_sudo_only(roads):
    assert cpap_harvest._sh(["x"], 5, sudo=True, stdin="k") == (0, "ok")
    assert cpap_harvest._sh(["x"], 5) == (0, "ok")
    assert [r[:2] for r in roads] == [("run_sudo", "sudo"), ("run", "x")]
    assert roads[0][2] == {"text": True, "timeout": 5, "input": "k"}


def test_a_control_verb_uses_the_soft_stop_and_a_deploy_does_not(roads):
    """A stop in the middle of a deploy can be worse than a late end, so that verb waits for a ruling."""
    for verb in ("restart", "reload", "deploy"):
        assert daemon_control.run(verb, timeout=7)["ok"]
    assert [r[:2] for r in roads] == [("run_sudo", "sudo"), ("run_sudo", "sudo"), ("run", "sudo")]
    text = {"text": True, "encoding": "utf-8", "errors": "replace", "timeout": 7}
    assert roads[0][2] == text and roads[2][2] == {"capture_output": True, **text}
