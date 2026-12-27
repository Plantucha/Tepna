# tepna-capture — tests/test_tepna_watchdog_sh.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# deploy/tepna-watchdog.sh — the cron watchdog, run end to end against a temp captures directory with
# `sudo`, `systemctl`, `sleep` and `date +%F` stubbed on PATH. Pinned: an explained silence restarts nothing, an
# unexplained one restarts once, the daily budget holds, a stale status file restarts, and a wedge
# seen twice resets the radio. An unwritable counter stands down, and a failed decision helper is
# UNREAD, never OK. Device names and addresses are synthetic.

import datetime as dt
import json
import os
import shutil
import subprocess
import sys

import pytest

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SH = os.path.join(HERE, "deploy", "tepna-watchdog.sh")
DATE = shutil.which("date")  # the real one, for the stub
OLD = (dt.datetime.now() - dt.timedelta(hours=2)).isoformat()


# One day for the whole file. The script asks `date` for it, so `_run` answers with this one: a test run that
# passes midnight kept two days before.
_DAY = dt.date.today()
TODAY = _DAY.isoformat()
YESTERDAY = (_DAY - dt.timedelta(days=1)).isoformat()


def _run(tmp_path, status, *, active=True, fixes=None, status_age=0, py=None, files=None, exit_rc=0):
    cap = tmp_path / "cap"
    cap.mkdir(exist_ok=True)
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(exist_ok=True)
    calls = tmp_path / "calls.log"
    (bin_dir / "sudo").write_text(f'#!/bin/sh\necho "sudo $*" >> "{calls}"\n')
    rc = 0 if active else 3
    (bin_dir / "systemctl").write_text(f'#!/bin/sh\n[ "$1" = is-active ] || exit 1\nexit {rc}\n')
    (bin_dir / "sleep").write_text("#!/bin/sh\nexit 0\n")
    (bin_dir / "date").write_text(f'#!/bin/sh\n[ "$1" = +%F ] && echo {TODAY} && exit 0\nexec {DATE} "$@"\n')
    for f in ("sudo", "systemctl", "sleep", "date"):
        (bin_dir / f).chmod(0o755)
    if status is not None:
        p = cap / "status.json"
        p.write_text(json.dumps(status))
        t = dt.datetime.now().timestamp() - status_age
        os.utime(p, (t, t))
    if fixes is not None:
        (cap / ".watchdog-fixes").write_text(f"{TODAY} {fixes}\n")
    # files: {name: (count, mode)} — a dated counter file under the captures dir, then its mode
    for name, (count, mode) in (files or {}).items():
        f = cap / name
        f.write_text(f"{TODAY} {count}\n")
        f.chmod(mode)
    env = {
        **os.environ,
        "PATH": f"{bin_dir}:{os.environ['PATH']}",
        "TEPNA_CAPTURES": str(cap),
        "TEPNA_PY": sys.executable if py is None else py,
        "TEPNA_RESTART": "/x/tepna-restart.sh",
    }
    r = subprocess.run(["bash", SH], capture_output=True, text=True, env=env)
    assert r.returncode == exit_rc, r.stderr
    log = (cap / "watchdog.log").read_text()
    sudo = calls.read_text() if calls.exists() else ""
    return log, sudo


def _status(**dev):
    return {"gates": {}, "devices": {"Strap A": {"connected": True, "last_sample": OLD, "address": "AA:01", **dev}}}


def test_executable_in_git_terms():
    assert os.access(SH, os.X_OK)


def test_explained_silence_restarts_nothing(tmp_path):
    st = _status()
    st["gates"] = {"offline_slot": "Strap A"}
    log, sudo = _run(tmp_path, st)
    assert sudo == ""
    assert "SKIP explained silence: Strap A=" in log and ":offline-slot" in log
    assert "OK  status" in log and "Strap:up" in log


def test_charging_silence_restarts_nothing(tmp_path):
    log, sudo = _run(tmp_path, _status(charging=True))
    assert sudo == ""
    assert ":charging" in log


def test_unexplained_silence_restarts_once(tmp_path):
    log, sudo = _run(tmp_path, _status())
    assert sudo == "sudo -n /x/tepna-restart.sh restart\n"
    assert "FAULT connected-but-silent: Strap A=" in log
    assert "restart 1/3" in log
    assert (tmp_path / "cap" / ".watchdog-fixes").read_text().split()[1] == "1"


def test_budget_holds(tmp_path):
    log, sudo = _run(tmp_path, _status(), fixes=3)
    assert sudo == ""
    assert "WOULD-FIX" in log


def test_stale_status_restarts(tmp_path):
    log, sudo = _run(tmp_path, _status(charging=True), status_age=900)
    assert "FAULT status.json stale" in log
    assert sudo.endswith("restart\n")


def test_no_status_and_inactive_daemon_restart(tmp_path):
    log, sudo = _run(tmp_path, None)
    assert "FAULT no status.json" in log and sudo.endswith("restart\n")
    log, sudo = _run(tmp_path, _status(), active=False)
    assert "FAULT daemon inactive" in log


def test_wedge_twice_resets_the_radio(tmp_path):
    st = {"devices": {"Strap A": {"connected": False, "last_error": "org.bluez.Error.InProgress"}}}
    log, sudo = _run(tmp_path, st)
    assert "adapter wedge seen (1x" in log and sudo == ""
    log, sudo = _run(tmp_path, st)
    assert "radio reset 1/2" in log
    assert sudo == "sudo -n /x/tepna-restart.sh radio\n"


# ── a step that fails is named, and the daily caps hold (Tern batch 295, HXT-26) ────────────────────
def _failing_py(tmp_path, mode):
    """A TEPNA_PY that fails one `watchdog_silence.py <mode>` call and runs every other call for real."""
    stub = tmp_path / "py"
    stub.write_text(f'#!/bin/sh\n[ "$2" = {mode} ] && {{ echo "boom" >&2; exit 1; }}\nexec "{sys.executable}" "$@"\n')
    stub.chmod(0o755)
    return str(stub)


def _block(tmp_path, name):
    """No counter can be written: a folder stands where its new file goes. A disk with no space acts the same."""
    (tmp_path / "cap" / f"{name}.new").mkdir(parents=True)


def test_an_unwritable_restart_counter_stands_down(tmp_path):
    """Six cycles used to give six restarts, each logged "restart 1/3": the count lived only in memory."""
    _block(tmp_path, ".watchdog-fixes")
    for i in range(4):
        # exit 1: the cycle's last write is the counter too, and that failure reaches the timer's journal
        log, sudo = _run(tmp_path, _status(), fixes=0 if i == 0 else None, exit_rc=1)
        assert sudo == ""
    assert "restart 1/3" not in log
    assert log.count("the restart counter") == 4 and "cannot be written — standing down" in log


def test_an_unwritable_radio_counter_stands_down(tmp_path):
    st = {"devices": {"Strap A": {"connected": False, "last_error": "org.bluez.Error.InProgress"}}}
    _block(tmp_path, ".watchdog-wedge.radio")
    log, sudo = _run(tmp_path, st, files={".watchdog-wedge": ("1", 0o644), ".watchdog-wedge.radio": ("0", 0o644)})
    assert sudo == ""
    assert "the radio counter" in log and "radio reset 1/2" not in log


def test_a_failed_silence_helper_is_not_ok_and_restarts_nothing(tmp_path):
    """The helper failed, `$stale` was empty, and the cycle logged "OK" over no device at all."""
    log, sudo = _run(tmp_path, _status(), py=_failing_py(tmp_path, "silent"))
    assert sudo == ""
    assert "UNREAD streams: watchdog_silence.py silent exited 1 — no device examined, nothing restarted" in log
    assert "OK  status" not in log and "boom" in log


def test_a_failed_wedge_helper_leaves_the_wedge_counter_alone(tmp_path):
    """The helper failed and the counter reset to 0, so a real wedge could never reach two sightings."""
    log, sudo = _run(
        tmp_path, _status(charging=True), py=_failing_py(tmp_path, "wedged"), files={".watchdog-wedge": ("1", 0o644)}
    )
    assert sudo == ""
    assert "UNREAD adapter wedge: watchdog_silence.py wedged exited 1 — the wedge counter stays at 1" in log
    assert (tmp_path / "cap" / ".watchdog-wedge").read_text().split()[1] == "1"


def test_a_failed_summary_names_itself_on_the_ok_line(tmp_path):
    log, _ = _run(tmp_path, _status(charging=True), py=_failing_py(tmp_path, "summary"))
    assert "OK  status" in log and "device summary unread (rc 1)" in log


# ── a counter that nobody can read is a full limit for one day, and for one day only ────────────────
WEDGED = {"devices": {"Strap A": {"connected": False, "last_error": "org.bluez.Error.InProgress"}}}
UNREADABLE = [
    "",
    "\n",
    "word\n",
    f"{TODAY}\n",
    f"{TODAY} two\n",
    f"{TODAY} -1\n",
    f"{TODAY} 1 1\n",
    f"{YESTERDAY}\n",
    "3\n",
    "word 1\n",
]


@pytest.mark.parametrize("text", UNREADABLE)
def test_an_unreadable_restart_counter_is_the_full_limit_for_today_only(tmp_path, text):
    f = tmp_path / "cap" / ".watchdog-fixes"
    f.parent.mkdir()
    f.write_text(text)
    log, sudo = _run(tmp_path, _status())
    assert sudo == "" and "already used 3/3 restarts today" in log
    assert log.count("UNREADABLE counter") == 1
    assert f.read_text() == f"{TODAY} 3\n", "the date of today, so that tomorrow starts at 0"
    log, sudo = _run(tmp_path, _status())
    assert sudo == "" and log.count("UNREADABLE counter") == 1
    f.write_text(f"{YESTERDAY} 3\n")  # the same file, one day later
    log, sudo = _run(tmp_path, _status())
    assert "restart 1/3" in log and sudo.count("restart\n") == 1


@pytest.mark.parametrize("text", UNREADABLE)
def test_an_unreadable_radio_counter_is_the_full_limit_for_today_only(tmp_path, text):
    f = tmp_path / "cap" / ".watchdog-wedge.radio"
    f.parent.mkdir()
    f.write_text(text)
    log, sudo = _run(tmp_path, WEDGED, files={".watchdog-wedge": ("1", 0o644)})
    assert sudo == "" and "radio resets exhausted 2/2" in log
    assert f.read_text() == f"{TODAY} 2\n"
    f.write_text(f"{YESTERDAY} 2\n")
    log, sudo = _run(tmp_path, WEDGED)
    assert "radio reset 1/2" in log and sudo == "sudo -n /x/tepna-restart.sh radio\n"


@pytest.mark.parametrize("text", ["", "word\n"])
def test_an_unreadable_sighting_counter_is_no_sighting(tmp_path, text):
    """It is no budget. A word in it stopped the script before each later check."""
    f = tmp_path / "cap" / ".watchdog-wedge"
    f.parent.mkdir()
    f.write_text(text)
    log, sudo = _run(tmp_path, WEDGED)
    assert "adapter wedge seen (1x" in log and sudo == "" and "OK  status" in log
    assert f.read_text() == f"{TODAY} 1\n"


def test_a_count_with_a_zero_in_front_is_a_decimal_number(tmp_path):
    log, sudo = _run(tmp_path, _status(), fixes="08")
    assert sudo == "" and "already used 8/3" in log


def test_a_failed_write_keeps_the_count_of_before(tmp_path):
    """The old write opened the counter itself, so a disk with no space left it empty."""
    _block(tmp_path, ".watchdog-fixes")
    log, sudo = _run(tmp_path, _status(), fixes=2, exit_rc=1)
    assert sudo == "" and "cannot be written — standing down" in log
    assert (tmp_path / "cap" / ".watchdog-fixes").read_text() == f"{TODAY} 2\n"
