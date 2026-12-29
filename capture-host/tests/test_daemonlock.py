# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
#
# One capture daemon for each root (residue `2026-12-27-the-capture-daemon-has-no-lock-against-a-second-copy`).
import asyncio
import errno
import fcntl
import os
import signal
import subprocess
import sys

import pytest

import capture
import daemonlock

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


@pytest.fixture(autouse=True)
def _no_lock_outlives_its_test():
    yield
    while daemonlock._held:
        os.close(daemonlock._held.popitem()[1])


@pytest.fixture
def other_copy():
    """Start another process that takes the lock, and wait until it has it."""
    procs = []

    def start(root, instance=None):
        code = (
            f"import daemonlock, sys; print(daemonlock.take({str(root)!r}, {instance!r}), flush=True); sys.stdin.read()"
        )
        p = subprocess.Popen(
            [sys.executable, "-c", code], cwd=HERE, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True
        )
        procs.append(p)
        assert p.stdout.readline() == "True\n"
        return p

    yield start
    for p in procs:
        p.kill()
        p.communicate()


def test_a_second_copy_does_not_start_and_says_what_to_do(tmp_path, other_copy):
    other_copy(tmp_path)
    path = str(tmp_path / ".tepna-capture.lock")
    before = len(os.listdir("/proc/self/fd"))
    with pytest.raises(SystemExit) as e:
        daemonlock.take(str(tmp_path), None)
    assert e.value.code == (
        f"another capture daemon runs on {tmp_path}, so this copy does not start. "
        f"`fuser -v {path}` names its process. Stop that one first."
    )
    assert daemonlock._held == {} and len(os.listdir("/proc/self/fd")) == before


def test_the_lock_ends_with_a_process_that_a_SIGKILL_ends(tmp_path, other_copy):
    """The file stays on the disk, and it stops nobody."""
    p = other_copy(tmp_path)
    p.send_signal(signal.SIGKILL)
    p.wait()
    assert (tmp_path / ".tepna-capture.lock").read_bytes() == b""
    assert daemonlock.take(str(tmp_path), None) is True


def test_each_INSTANCE_and_each_ROOT_has_its_own_lock(tmp_path, other_copy):
    other_copy(tmp_path / "a", "sena")
    assert daemonlock.take(str(tmp_path / "a"), "onboard") is True
    assert daemonlock.take(str(tmp_path / "a"), None) is True
    assert daemonlock.take(str(tmp_path / "b"), "sena") is True
    with pytest.raises(SystemExit):
        daemonlock.take(str(tmp_path / "a"), "sena")
    assert sorted(os.listdir(tmp_path / "a")) == [
        ".tepna-capture.lock",
        ".tepna-capture@onboard.lock",
        ".tepna-capture@sena.lock",
    ]


def test_one_process_can_take_its_own_lock_again_and_keeps_one_descriptor(tmp_path):
    assert daemonlock.take(str(tmp_path), None) is True
    before = len(os.listdir("/proc/self/fd"))
    assert daemonlock.take(str(tmp_path), None) is True
    assert len(os.listdir("/proc/self/fd")) == before and len(daemonlock._held) == 1


def test_a_lock_file_that_nobody_can_WRITE_still_takes_the_lock(tmp_path):
    """A start by hand as another user makes a file that the service can read and cannot write."""
    path = tmp_path / ".tepna-capture.lock"
    path.touch()
    path.chmod(0o444)
    assert daemonlock.take(str(tmp_path), None) is True


def test_a_new_lock_file_lets_each_user_READ_it(tmp_path):
    old = os.umask(0)
    try:
        daemonlock.take(str(tmp_path), None)
    finally:
        os.umask(old)
    assert (tmp_path / ".tepna-capture.lock").stat().st_mode & 0o777 == 0o644


def test_a_root_that_cannot_hold_the_file_gives_a_WARNING_and_no_stop(tmp_path, caplog):
    (tmp_path / "root").write_text("a file, not a folder")
    with caplog.at_level("WARNING"):
        assert daemonlock.take(str(tmp_path / "root"), None) is False
    (said,) = [r.getMessage() for r in caplog.records]
    assert said.startswith(f"daemon lock: {tmp_path}/root/.tepna-capture.lock cannot be opened (")
    assert said.endswith("), so nothing stops a second copy") and "File exists" in said


def test_a_file_system_with_no_locks_gives_a_WARNING_and_no_stop(tmp_path, monkeypatch, caplog):
    def no_locks(_fd, _how):
        raise OSError(errno.ENOLCK, "No locks available")

    monkeypatch.setattr(fcntl, "flock", no_locks)
    before = len(os.listdir("/proc/self/fd"))
    with caplog.at_level("WARNING"):
        assert daemonlock.take(str(tmp_path), None) is False
    assert [r.getMessage() for r in caplog.records] == [
        f"daemon lock: {tmp_path}/.tepna-capture.lock takes no lock ([Errno {errno.ENOLCK}] No locks available), "
        "so nothing stops a second copy"
    ]
    assert daemonlock._held == {} and len(os.listdir("/proc/self/fd")) == before


@pytest.mark.parametrize("argv, instance", [([], None), (["--instance", "sena"], "sena")])
def test_the_daemon_stops_at_the_lock_BEFORE_it_reads_or_writes_the_root(
    tmp_path, monkeypatch, other_copy, argv, instance
):
    root = tmp_path / "root"
    other_copy(root, instance)
    cfg = tmp_path / "config.yaml"
    cfg.write_text(f"root: {root}\ndevices: []\n")
    before = sorted(os.listdir(root))
    monkeypatch.setattr(capture.devcaps, "configure", lambda _p: pytest.fail("the second copy went past the lock"))
    monkeypatch.setattr(sys, "argv", ["capture.py", "--config", str(cfg), *argv])
    with pytest.raises(SystemExit, match="another capture daemon runs on"):
        asyncio.run(capture.main())
    assert sorted(os.listdir(root)) == before
