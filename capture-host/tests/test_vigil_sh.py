# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""`vigil.sh` — the bedside start/stop wrapper that launches every overnight capture.

It ran untracked on the box from 2026-07-25 to 2026-08-04, carrying four fixes that existed in exactly
one copy on one disk (VIGIL-OVERNIGHT-FINDINGS-2026-07-24 §P4.1). These tests are what let it come under
git without taking the fixes on trust: each one re-creates the bug and asserts it stays dead.

The daemon is faked — `VIGIL_PY` is a shell script, not python — so nothing here touches BLE or needs a
real capture.py. It does bind one ephemeral port, because `start`'s success path waits for the web port
to listen and a fake that never binds would only ever exercise the timeout branch. What is under test is
the process bookkeeping, which is where all four bugs lived."""

import os
import pathlib
import signal
import socket
import subprocess
import time

import pytest

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VIGIL = os.path.join(HERE, "vigil.sh")


def _free_port():
    """A port nobody else holds — the fake daemon binds it for real, so a fixed number would make this
    collide with a concurrent run (several sessions work this repo at once)."""
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture
def box(tmp_path):
    yield from _box(tmp_path)


def _box(tmp_path):
    """A fake capture-host: a config, and a `python` that binds the web port and then idles.

    The fake must NOT `exec` a helper — exec replaces /proc/<pid>/cmdline, and `is_vigil()` matches on
    `capture.py` being in it. Staying as `bash <fakepy> capture.py --config …` is what a real daemon
    looks like to the pid checks, which is the whole thing under test here."""
    d = tmp_path / "capture-host"
    d.mkdir()
    port = _free_port()
    (d / "capture.py").write_text("# fake\n")
    (d / "config.yaml").write_text(f"web:\n  host: 127.0.0.1\n  port: {port}\n")
    py = d / "fakepy"
    py.write_text(f"#!/usr/bin/env bash\npython3 -m http.server {port} --bind 127.0.0.1 >/dev/null 2>&1 &\nsleep 300\n")
    py.chmod(0o755)
    yield {
        "dir": d,
        "pid": tmp_path / "v.pid",
        "log": tmp_path / "v.log",
        "py": py,
        "port": port,
        "runcfg": tmp_path / "v.config.yaml",
    }
    _stop_servers(port)


def _stop_servers(port):
    """Stop each fake daemon of this box, for a test that did not. The port finds it, and never the pidfile:
    some tests write the pid of a stranger there, and its process group is the one of pytest."""
    for server in _procs_on_port(port):
        try:
            group = os.getpgid(server)
            if group == os.getpgrp():
                os.kill(server, signal.SIGKILL)
            else:
                os.killpg(group, signal.SIGKILL)  # the shell of the fake daemon also
        except ProcessLookupError:
            pass  # it ended after the listing


def _group_lives(group):
    try:
        os.killpg(group, 0)
    except ProcessLookupError:
        return False
    return True


def _run(box, *args, timeout=60, env=None):
    full = {
        **os.environ,
        "VIGIL_DIR": str(box["dir"]),
        "VIGIL_CONFIG": str(box["dir"] / "config.yaml"),
        "VIGIL_PY": str(box["py"]),
        "VIGIL_PIDFILE": str(box["pid"]),
        "VIGIL_LOG": str(box["log"]),
        "VIGIL_RUNCFG": str(box["runcfg"]),
        **(env or {}),
    }
    return subprocess.run(["bash", VIGIL, *args], capture_output=True, text=True, env=full, timeout=timeout)


def _procs_on_port(port):
    """PIDs of the stub servers bound to THIS box's port.

    THE PORT IS THE OWNERSHIP TOKEN, and that is what makes this a safe sweep rather than a
    pattern-kill. `_free_port` hands each box an ephemeral port the kernel has just confirmed is
    free, so no other session's stub — and nothing else on the machine — can carry it. Matching
    demands BOTH `http.server` and that exact port as whole argv entries, so a substring of some
    other number cannot collide either.

    A killed process's `cmdline` reads empty while it is a zombie, so a reaped stub stops matching
    here without waiting for its parent.
    """
    out = []
    for name in os.listdir("/proc"):
        if not name.isdigit():
            continue
        try:
            argv = (pathlib.Path("/proc") / name / "cmdline").read_bytes().split(b"\0")
        except OSError:
            continue  # the process exited between listdir and read — it is not a straggler
        if b"http.server" in argv and str(port).encode() in argv:
            out.append(int(name))
    return out


def _kill(box):
    """Kill the whole session, not the pid. `setsid` puts the daemon in its own session, so the
    http.server it backgrounded is not reaped by killing the shell alone.

    🔴 AND THE NO-PIDFILE PATH IS THE ONE THAT LEAKED. This used to `return` bare when the pidfile
    was absent or unparseable, attempting no kill at all — and that is precisely the state the
    pidfile and restart tests are built to produce, so the tests most likely to strand a server were
    the ones guaranteed not to reap it. Measured 2026-09-14 on rig-x870: two `python3 -m http.server`
    stubs alive at 26 h and 54 h, cwd under `pytest-of-michal/.../test_the_pidfile_names_the_dae0`
    and `.../test_restart_starts_a_stopped_0` — the two tests named by the mechanism. Both far
    outlived the fixture's own `sleep 300` parent, so the server survived its shell rather than
    losing a race.

    ⚠️ IT COSTS MEMORY, NOT DISK. `/tmp` here is a tmpfs, so the stranded pytest tmpdir is RESIDENT
    and belongs to no process — invisible to `ps`, and freed only by deleting the tree. Those two
    held 238 MB. The harness watchdog reaps other sessions' gates when the box reads low on memory
    (CLAUDE.md §4c), so a leaked stub is a cross-session cost.

    The pid path stays first: it is precise, and it takes the whole process group. The port sweep is
    the backstop for every path that reaches teardown with no usable pid.
    """
    p = None
    try:
        p = int(box["pid"].read_text().strip())
    except (OSError, ValueError):
        pass  # no usable pidfile — the leaking case; the port sweep below covers it
    if p is not None:
        for killer in (lambda: os.killpg(os.getpgid(p), 9), lambda: os.kill(p, 9)):
            try:
                killer()
                break
            except OSError:
                continue  # this strategy cannot reach it; the sweep below is the real backstop
    _stop_servers(box["port"])


# ── the four fixes, one test each ────────────────────────────────────────────────────────────────────


def test_start_returns_instead_of_becoming_the_daemons_parent(box):
    """BUG 1 — the foreground-subshell hang. `./vigil.sh start` once sat for 7 minutes with capture.py
    as its child (wchan=do_wait), holding the caller's stdout so piping it hung too. `setsid --fork`
    reparents the daemon to init and the parent exits at once.

    The timeout IS the assertion: the fake daemon sleeps 300 s, so a script that waits on its child
    cannot return inside 30 and this raises TimeoutExpired."""
    try:
        r = _run(box, "start", timeout=30)
        assert r.returncode == 0, f"start failed: {r.stdout}{r.stderr}"
    finally:
        _kill(box)


def test_the_pidfile_names_the_daemon_not_a_wrapper_corpse(box):
    """BUG 2 — `& echo $!` recorded the setsid wrapper, which dies in milliseconds. The pidfile then
    named a corpse, and after pid reuse, a stranger. The inner `sh` writes its OWN pid and then `exec`s
    over itself, so the number in the file is the daemon's."""
    try:
        _run(box, "start")
        time.sleep(1.0)
        pid = int(box["pid"].read_text().strip())
        os.kill(pid, 0)  # raises if it is a corpse
        cmdline = open(f"/proc/{pid}/cmdline", "rb").read().replace(b"\0", b" ").decode()
        assert "capture.py" in cmdline, f"pidfile names {pid}, which is not the daemon: {cmdline!r}"
    finally:
        _kill(box)


def test_restart_starts_a_stopped_daemon_instead_of_silently_doing_nothing(box):
    """BUG 3 — `stop`'s `exit 0` on the not-running path killed the whole script before `start` ever
    ran, so `restart` on an already-stopped box was a silent no-op that reported success. This is the
    one that loses a night: you think you restarted it, and nothing is recording."""
    try:
        assert not box["pid"].exists()
        r = _run(box, "restart")
        assert r.returncode == 0, f"restart failed: {r.stdout}{r.stderr}"
        time.sleep(1.0)
        assert box["pid"].exists(), "restart from stopped left no pidfile — the exit-0 no-op is back"
        os.kill(int(box["pid"].read_text().strip()), 0)
    finally:
        _kill(box)


def test_a_recycled_pid_running_something_else_is_not_our_daemon(box):
    """BUG 4 — pid-recycle safety. `kill -0 $p` says only "some process exists", so `stop` acting on a
    reused number signals a stranger. Every decision is made against /proc/<pid>/cmdline instead.

    Here the pidfile names a live process that is NOT capture.py; status must report not-running.

    The stranger is started WITH cwd == VIGIL_DIR on purpose. is_vigil() has two independent rejects —
    the cmdline check and a cwd check — and a stranger sitting in some other directory is caught by the
    cwd one, so the test would pass with the cmdline check deleted. Verified: with `case "$args" in
    *capture.py*` removed, the cwd-agnostic version of this test still passed. Pinning cwd to the match
    leaves the cmdline check as the only thing standing between the pidfile and a `kill`."""
    other = subprocess.Popen(["sleep", "300"], cwd=str(box["dir"]))
    try:
        box["pid"].write_text(str(other.pid))
        r = _run(box, "status")
        assert r.returncode == 3, f"a stranger's pid was accepted as our daemon: {r.stdout}"
        assert "not running" in r.stdout.lower()
    finally:
        other.kill()


def test_a_stranger_whose_cwd_cannot_be_read_is_NOT_our_daemon(box, tmp_path):
    """THE CONCURRENCY HOLE (2026-09-22). `is_vigil` accepted an EMPTY cwd — "unreadable, so do not
    convict" — and under pytest-xdist that is exactly what a neighbour's stub looks like for a moment:
    `capture.py` in its argv, its box directory already torn down, `readlink -f /proc/<pid>/cwd` failing.
    `running()`'s pgrep fallback then claimed it: `start` said "already running" and started nothing,
    `status` said RUNNING on a cold box — 3 of 6 rounds red at -n 8, red across worktrees too.

    Deterministic plant: a stranger with `capture.py` in argv whose cwd tree is removed under it, so the
    readlink fails the way a torn-down neighbour's does. Verified red on the old script."""
    nest = tmp_path / "gone" / "capture-host"
    nest.mkdir(parents=True)
    other = subprocess.Popen(["bash", "-c", "exec -a 'python capture.py --config x' sleep 300"], cwd=str(nest))
    try:
        nest.rmdir()
        nest.parent.rmdir()
        assert (
            subprocess.run(["readlink", "-f", f"/proc/{other.pid}/cwd"], capture_output=True, text=True).stdout.strip()
            == ""
        ), "the plant did not reproduce: the stranger's cwd still resolves"
        box["pid"].write_text(str(other.pid))
        r = _run(box, "status")
        assert r.returncode == 3 and "not running" in r.stdout.lower(), (
            f"an unreadable cwd was accepted as ours: {r.stdout}"
        )
    finally:
        other.kill()


# ── read-only verbs must not start anything ──────────────────────────────────────────────────────────


def test_url_prints_an_address_without_launching_a_daemon(box):
    """`url` is the verb you run to find the address from a phone; it must be inert."""
    r = _run(box, "url")
    assert r.returncode == 0
    assert str(box["port"]) in r.stdout, f"port from config.yaml not announced: {r.stdout}"
    assert not box["pid"].exists(), "the read-only `url` verb started a daemon"


def test_status_on_a_cold_box_reports_not_running(box):
    r = _run(box, "status")
    assert r.returncode == 3
    assert "not running" in r.stdout.lower()


# ── the sandbox these tests rely on ──────────────────────────────────────────────────────────────────


def test_vigil_sh_has_no_privileged_command():
    """These tests EXECUTE vigil.sh, so `test_no_test_executes_a_deploy_script_that_mutates_host_state
    _unguarded` requires a confirmation that it cannot reach real host state. That confirmation is this
    test, not the comment beside the allowlist — a prose claim is exactly what this repo keeps getting
    burned by.

    `ip` is deliberately absent from the list: lan_ip() calls `ip -4 route get`, which is a read. What
    must never appear is an address- or link-mutating form, so the check is on the mutating subcommands."""
    body = open(VIGIL, encoding="utf-8").read()
    code = "\n".join(ln for ln in body.splitlines() if not ln.lstrip().startswith("#"))
    for bad in (
        "sudo",
        "systemctl",
        "udevadm",
        "install -",
        "mount ",
        "chown",
        "chmod",
        "ip link",
        "ip addr",
        "ip route add",
        "ip route del",
    ):
        assert bad not in code, f"{bad!r} appears in vigil.sh — the test sandbox is no longer sound"


def test_every_path_vigil_sh_writes_is_redirectable():
    """The sandbox holds only because `_run()` can point every write somewhere harmless. VIGIL_DIR is the
    one that matters: its fallback is a hard-coded developer path, so a `stop` resolved against the
    default would signal the author's own live daemon rather than the fake."""
    code = open(VIGIL, encoding="utf-8").read()
    for var in ("VIGIL_DIR", "VIGIL_CONFIG", "VIGIL_PY", "VIGIL_PIDFILE", "VIGIL_LOG", "VIGIL_RUNCFG"):
        assert f"${{{var}:-" in code, f"{var} is no longer an override — tests could hit the real default"


def test_the_fixture_stops_a_daemon_that_the_test_leaves_running(tmp_path):
    made = _box(tmp_path)
    box = next(made)
    assert _run(box, "start", timeout=30).returncode == 0
    assert _procs_on_port(box["port"]), "no server ran, so the teardown had nothing to stop"
    next(made, None)  # the teardown, as pytest runs it
    end = time.monotonic() + 5
    while time.monotonic() < end and _procs_on_port(box["port"]):
        time.sleep(0.05)
    assert _procs_on_port(box["port"]) == []


def _lan(box, *args, **kw):
    """`vigil.sh` with VIGIL_HOST set, and TMPDIR inside the sandbox so a stray copy would be seen."""
    tmp = box["runcfg"].parent / "tmp"
    tmp.mkdir(exist_ok=True)
    return _run(box, *args, env={"VIGIL_HOST": "0.0.0.0", "TMPDIR": str(tmp)}, **kw)


def _copies(box):
    """Every file outside the config folder that holds the secret of the config."""
    top = box["runcfg"].parent
    return sorted(
        p.name for p in top.rglob("*") if p.is_file() and p.parent != box["dir"] and b"s3cret" in p.read_bytes()
    )


@pytest.fixture
def secret_box(box):
    cfg = box["dir"] / "config.yaml"
    cfg.write_text(cfg.read_text() + "  token: s3cret\nother:\n  host: keep-me\n")
    return box


def test_a_command_that_starts_nothing_leaves_no_copy_of_the_config(secret_box):
    """The fault: `status` and `url` wrote the copy too, one new file on each call."""
    r = _lan(secret_box, "url")
    assert r.returncode == 0 and f"0.0.0.0:{secret_box['port']}" in r.stdout
    assert _lan(secret_box, "status").returncode == 3
    assert _lan(secret_box, "nonsense").returncode == 2
    assert _copies(secret_box) == []


def test_a_LAN_start_writes_ONE_private_copy_and_stop_removes_it(secret_box):
    box = secret_box
    # A link somebody left at the fixed name must be replaced, never written through.
    victim = box["runcfg"].parent / "victim"
    victim.write_text("mine")
    box["runcfg"].symlink_to(victim)
    r = _lan(box, "start", timeout=30)
    assert r.returncode == 0, f"start failed: {r.stdout}{r.stderr}"
    assert victim.read_text() == "mine" and not box["runcfg"].is_symlink()
    assert box["runcfg"].stat().st_mode & 0o777 == 0o600
    text = box["runcfg"].read_text()
    assert f"web:\n  host: 0.0.0.0\n  port: {box['port']}\n" in text and "other:\n  host: keep-me\n" in text
    argv = pathlib.Path(f"/proc/{box['pid'].read_text().strip()}/cmdline").read_bytes().split(b"\0")
    assert os.fsencode(box["runcfg"]) in argv, "the daemon does not run off the copy"
    # A second start, a status and a url on the running daemon add nothing.
    for cmd in ("start", "status", "url"):
        assert _lan(box, cmd).returncode == 0
    assert _copies(box) == [box["runcfg"].name]
    assert _run(box, "stop").returncode == 0  # WITHOUT the variable: the copy goes all the same
    assert _copies(box) == [] and not box["runcfg"].exists()
    assert "host: 127.0.0.1" in (box["dir"] / "config.yaml").read_text(), "the repo config was edited"


def test_a_stop_with_nothing_running_removes_a_copy_that_a_dead_daemon_left(secret_box):
    secret_box["runcfg"].write_text("token: s3cret\n")
    assert "not running" in _run(secret_box, "stop").stdout
    assert _copies(secret_box) == []


def test_a_daemon_that_dies_at_startup_leaves_no_copy(secret_box):
    secret_box["py"].write_text("#!/usr/bin/env bash\nexit 1\n")
    r = _lan(secret_box, "start", timeout=30)
    assert r.returncode == 1 and "exited during startup" in r.stdout
    assert _copies(secret_box) == []


def test_a_copy_that_cannot_be_written_stops_the_start_and_names_the_path(secret_box):
    box = secret_box
    box["runcfg"].mkdir()  # `mv -T` cannot replace a folder with a file
    r = _lan(box, "start", timeout=30)
    assert r.returncode == 1 and "could not write the run-time config" in r.stdout and str(box["runcfg"]) in r.stdout
    assert not box["pid"].exists() and _procs_on_port(box["port"]) == []
    assert _copies(box) == [], "the half-made copy stayed behind"


def test_the_teardown_reaps_the_stub_when_the_pidfile_is_GONE(box):
    """REGRESSION — the no-pidfile path used to attempt no kill at all, stranding the stub forever.

    This reproduces the exact state the pidfile and restart tests leave behind: a started daemon whose
    pidfile is unreadable by teardown. Before the fix `_kill` returned bare here and the backgrounded
    `http.server` outlived the run — measured at 26 h and 54 h on two real stragglers, holding 238 MB
    of tmpfs between them.

    The assertion is on the PORT rather than on a pid, because the pid is precisely what is missing in
    the failing case; the port is the one handle that survives it.
    """
    r = _run(box, "start", timeout=30)
    assert r.returncode == 0, f"start failed: {r.stdout}{r.stderr}"
    servers = _procs_on_port(box["port"])
    assert servers, "the fixture never started a stub — the test would pass vacuously"
    group = os.getpgid(servers[0])
    box["pid"].unlink()  # the leaking state, reproduced exactly
    try:
        _kill(box)
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline and _procs_on_port(box["port"]):
            time.sleep(0.05)
        assert _procs_on_port(box["port"]) == [], (
            "teardown left a stub bound to this box's port — it will outlive the run"
        )
        while time.monotonic() < deadline and _group_lives(group):
            time.sleep(0.05)
        assert not _group_lives(group), "the server is gone, but the shell that started it waits for 300 s"
    finally:
        for stray in _procs_on_port(box["port"]):
            try:
                os.kill(stray, 9)
            except OSError:
                pass  # a failing assertion must not itself leak the thing it is complaining about
