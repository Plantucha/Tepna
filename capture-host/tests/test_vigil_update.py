# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""`tepna-update.sh` — the unattended deploy-completer (VIGIL-AUTO-UPDATE).

The thing under test is mostly a set of REFUSALS, so that is what these assert. A updater that restarts
when it should not is worse than no updater at all: the box was already surviving stale code, and the
failure this could newly introduce is a destroyed night."""

import contextlib
import fcntl
import hashlib
import json
import os
import signal
import subprocess
import time

import pytest

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
UPD = os.path.join(HERE, "tepna-update.sh")
DEPLOY_ROOT = "/opt/tepna/capture-host"  # the path the installed units name; maps back onto HERE


def _git(d, *a):
    return subprocess.run(
        ["git", "-C", str(d), *a],
        capture_output=True,
        text=True,
        env={
            **os.environ,
            "GIT_AUTHOR_NAME": "t",
            "GIT_AUTHOR_EMAIL": "t@t",
            "GIT_COMMITTER_NAME": "t",
            "GIT_COMMITTER_EMAIL": "t@t",
        },
    )


@pytest.fixture(autouse=True)
def _no_live_version_fetch(monkeypatch):
    """🔴 NO TEST IN THIS FILE ASKS THE HOST WHAT IS RUNNING ON IT.

    `_run` above states the version answer. This guard is the proof of it, never the fix: it refuses any
    invocation of `tepna-update.sh` whose environment would fall through to the `curl` default. A new
    helper, or a hand-built `subprocess.run`, therefore cannot reintroduce the leak quietly.

    The check reads the CALL, because the leak is a call the script makes and not a value it returns."""
    real = subprocess.run

    def guarded(cmd, **kw):
        if isinstance(cmd, (list, tuple)) and UPD in cmd:
            got = (kw.get("env") or {}).get("TEPNA_VERSION_FETCH")
            assert got is not None, (
                "this run of tepna-update.sh carries no TEPNA_VERSION_FETCH, so the script would curl "
                "the monitor on the host that runs the suite"
            )
            assert "curl" not in got and "http" not in got, (
                f"TEPNA_VERSION_FETCH={got!r} reaches the network. A test states the daemon's answer; "
                "it never asks the box for one"
            )
        return real(cmd, **kw)

    monkeypatch.setattr(subprocess, "run", guarded)


def test_no_test_in_this_file_can_reach_the_default_version_fetch():
    """THE PLANT for the guard above. Both shapes that would read the live box are refused before `bash`
    starts: an environment with no `TEPNA_VERSION_FETCH` at all, and one that sets it to a `curl`."""
    bare = {"PATH": os.environ["PATH"]}
    with pytest.raises(AssertionError, match="carries no TEPNA_VERSION_FETCH"):
        subprocess.run(["bash", UPD], capture_output=True, text=True, env=bare)
    with pytest.raises(AssertionError, match="reaches the network"):
        subprocess.run(
            ["bash", UPD],
            capture_output=True,
            text=True,
            env={**bare, "TEPNA_VERSION_FETCH": "curl -fsS http://127.0.0.1:8760/api/version"},
        )


@pytest.fixture
def box(tmp_path):
    """An upstream repo, a checkout of it, a status.json, and a fake restart helper that records calls."""
    up = tmp_path / "upstream"
    up.mkdir()
    _git(up, "init", "-q", "-b", "main")
    (up / "README").write_text("v1\n")
    _git(up, "add", "README")
    _git(up, "commit", "-qm", "v1")

    repo = tmp_path / "opt-tepna"
    subprocess.run(["git", "clone", "-q", str(up), str(repo)], check=True, capture_output=True)

    status = tmp_path / "status.json"
    _write_status(status, {"Ring": False})

    called = tmp_path / "restart-calls"
    helper = tmp_path / "tepna-restart.sh"
    helper.write_text(f'#!/usr/bin/env bash\necho "$@" >> {called}\nexit 0\n')
    helper.chmod(0o755)

    # The drift installer, ABSENT by default: a test that wants it writes it. Without the override the
    # suite would sudo the box's real /usr/local/lib/tepna/tepna-sysfiles.sh, which clones GitHub.
    sysfiles = tmp_path / "tepna-sysfiles.sh"

    # The deployed-SHA marker, isolated per test. On the box it lives in /run — cleared on boot, which
    # is correct, because after a boot the daemon started on whatever was checked out.
    return {
        "up": up,
        "repo": repo,
        "status": status,
        "helper": helper,
        "called": called,
        "sysfiles": sysfiles,
        "mark": tmp_path / "deployed-sha",
        "fails": tmp_path / "update-fails",
        "defers": tmp_path / "update-defers",
        "unit": tmp_path / "tepna-capture.service",
        "unit_owed": tmp_path / "update-unit-owed",
        "reload_owed": tmp_path / "reload-owed-systemd",
        "lock": tmp_path / "update.lock",
        # An EMPTY sysfs stand-in: a radio with no connections, which is what the interlock must allow.
        # Tests that need links create `hciN:HANDLE` entries in it.
        "ble": _mkdir(tmp_path / "ble-sysfs"),
        "ble_seen": tmp_path / "ble-last-link",
        # THE ALERT SEAM, isolated per test. Without it the EXIT trap would run the box venv's python
        # against a real config.yaml, and a failing-streak test could publish to a live topic. The
        # recorder writes its argv and exits $FAKE_ALERT_EXIT (0 = delivered).
        "alert_py": _recorder(tmp_path / "alert-py", tmp_path / "alert-calls"),
        "alert_calls": tmp_path / "alert-calls",
        # The package-floor question goes through the same interpreter. The recorder answers it from
        # $FAKE_FLOORS (default: each floor is met) and keeps it out of `alert-calls`.
        "floor_calls": tmp_path / "alert-calls.floors",
        "floors_mark": tmp_path / "update-fails.floors",
        "alert_cfg": tmp_path / "absent-config.yaml",
    }


def _recorder(path, calls):
    path.write_text(
        "#!/usr/bin/env bash\n"
        'case "$1" in\n'
        f'  */devfloors.py) echo "$@" >> {calls}.floors; printf "%b\\n" "${{FAKE_FLOORS-runtime-floors=MET 2 floor(s)}}"\n'
        '    exit "${FAKE_FLOORS_EXIT:-0}" ;;\n'
        "esac\n"
        f'echo "$@" >> {calls}\n'
        'exit "${FAKE_ALERT_EXIT:-0}"\n'
    )
    path.chmod(0o755)
    return path


def _write_status(path, devices, top=None, publish=True, age=0.0):
    d = {
        "updated": "now",
        "devices": {
            n: ({"connected": True, "recording": r} if publish else {"connected": True}) for n, r in devices.items()
        },
    }
    if publish:
        d["recording"] = any(devices.values()) if top is None else top
    path.write_text(json.dumps(d))
    if age:
        t = time.time() - age
        os.utime(path, (t, t))


def _mkdir(p):
    p.mkdir(parents=True, exist_ok=True)
    return p


def _run(box, *mode, **env):
    """Drive the updater as the timer does (no argument), or as the button does (`"--no-restart"`)."""
    e = {
        **os.environ,
        "TEPNA_REPO_DIR": str(box["repo"]),
        "TEPNA_STATUS_JSON": str(box["status"]),
        "TEPNA_RESTART_SH": str(box["helper"]),
        "TEPNA_SYSFILES_SH": str(box["sysfiles"]),
        "TEPNA_SUDO": "env",
        "TEPNA_DEPLOYED_MARK": str(box["mark"]),
        # Isolated per test. Without this the suite would write the streak marker to the REAL
        # /srv/tepna path, which on the box itself is a live operational file.
        "TEPNA_FAIL_MARK": str(box["fails"]),
        # Isolated for the same reason: the defaults are the live unit file and a live marker.
        "TEPNA_DAEMON_UNIT_FILE": str(box["unit"]),
        "TEPNA_UNIT_OWED_MARK": str(box["unit_owed"]),
        "TEPNA_RELOAD_OWED_MARK": str(box["reload_owed"]),
        # Same isolation for the DEFERRAL streak marker, and for the same reason: the default path is
        # a live operational file on the box.
        "TEPNA_DEFER_MARK": str(box["defers"]),
        # The single-run lock, isolated per test for the same reason as the two markers above — the
        # default path is a live operational file on the box, and a test must not take the box's lock.
        "TEPNA_LOCK_FILE": str(box["lock"]),
        # ⚠️ THE BLE INTERLOCK IS ISOLATED PER TEST OR THE SUITE READS THE REAL RADIO. Without these
        # two, every "restarts when idle" case below would consult the HOST's /sys/class/bluetooth: on
        # a developer box with a wearable connected it defers and the test fails, and in CI there is no
        # /sys/class/bluetooth at all, which the interlock reads as `unknown` — also a deferral. Both
        # would present as this updater being broken. An EMPTY directory is the "no links" case.
        "TEPNA_BLE_SYSFS": str(box["ble"]),
        "TEPNA_BLE_SEEN_MARK": str(box["ble_seen"]),
        "TEPNA_PYTHON": str(box["alert_py"]),
        "TEPNA_CONFIG": str(box["alert_cfg"]),
        # 🔴 THE DAEMON'S ANSWER IS STATED BY THE TEST, NEVER FETCHED. `tepna-update.sh:85` defaults
        # `VERSION_FETCH` to a `curl` at the monitor on 127.0.0.1:8760, and this helper hands the script
        # the ambient environment. On vigil the monitor answers, so the LIVE box decided the gate for every
        # test that states no value of its own. Measured by deleting this line again: 97 of the 109 tests
        # this file collects then fail on the guard below, and the 11 that state their own value pass.
        # Shrike logged 87 runs reaching the fetch (Tern batch 36 row I-1).
        #
        # `false` prints nothing and exits non-zero, which is exactly the "daemon not answering" case the
        # marker fallback at :660 exists for — the same case a rig with no monitor already produced. The
        # version-gate tests pass their own command, and `**env` lands AFTER this line, so theirs wins.
        "TEPNA_VERSION_FETCH": "false",
        **env,
    }
    return subprocess.run(["bash", UPD, *mode], capture_output=True, text=True, env=e)


def _advance(box, path="capture-host/capture.py"):
    """Land a new commit upstream, so the checkout has something to fast-forward to.

    The default touches the DAEMON'S code. Since the content gate (§5b) a commit that moves only files
    outside `capture-host/` — the repo's dominant case: docs, briefs, bundles — is deployed WITHOUT a
    restart, so a test that wants a restart must change something the daemon actually runs. Pass
    `path="README"` for the docs-only shape."""
    p = box["up"] / path
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(f"v{time.time_ns()}\n")
    _git(box["up"], "add", path)
    _git(box["up"], "commit", "-qm", f"touch {path}")


def _upstream_checker(box, body):
    """Put a stub check-system-files.sh UPSTREAM, so the checkout acquires it by fast-forward.

    Committing it in the clone and pushing does not work and the reason is this repo's own §2b: `up` has
    `main` checked out, so git REFUSES the push — after which the clone is ahead, `_advance` moves `up`
    independently, and the two have diverged. Which the updater then correctly refuses, and the test
    reads as "it didn't restart"."""
    d = box["up"] / "capture-host" / "deploy"
    d.mkdir(parents=True, exist_ok=True)
    chk = d / "check-system-files.sh"
    chk.write_text(body)
    chk.chmod(0o755)
    _git(box["up"], "add", "-A")
    _git(box["up"], "commit", "-qm", "checker")


# ---------------------------------------------------------------- the refusals


def test_a_dirty_checkout_is_never_touched(box):
    """Someone edited a file ON THE BOX. That edit may be the only copy in existence and it may be the
    reason the box is currently working. Fast-forwarding over it is not an option, and neither is
    stashing it — CLAUDE.md §2's rule about trees you did not dirty applies with more force here,
    because nothing is watching."""
    (box["repo"] / "README").write_text("someone was debugging\n")
    _advance(box)
    r = _run(box)
    assert r.returncode == 1
    assert "uncommitted changes" in r.stderr
    assert _git(box["repo"], "rev-parse", "HEAD").stdout != _git(box["up"], "rev-parse", "HEAD").stdout


def test_the_dirty_check_measures_the_TREE_not_the_ref(box):
    """CLAUDE.md §2b, applied. An untracked file is invisible to any ref comparison and to `git diff`,
    but it is still someone's work. `status --porcelain` is the check that sees it."""
    (box["repo"] / "NOTES.txt").write_text("in-flight\n")
    r = _run(box)
    assert r.returncode == 1 and "uncommitted" in r.stderr


@pytest.mark.parametrize("age_h, named", [(None, False), (1, False), (23, False), (25, True), (2900, True)])
def test_a_git_lock_older_than_one_day_is_named_and_stays(box, age_h, named):
    """Git skips its clean-up with no message while this lock exists, so the store grows."""
    lock = box["repo"] / ".git" / "gc.pid.lock"
    if age_h is not None:
        lock.write_text("")
        at = time.time() - age_h * 3600
        os.utime(lock, (at, at))
    r = _run(box)
    assert r.returncode == 0, r.stderr
    assert (f"WARN: {lock} is older than one day" in r.stderr) is named
    assert lock.exists() is (age_h is not None)


def test_a_checkout_on_another_branch_is_refused(box):
    _git(box["repo"], "checkout", "-q", "-b", "experiment")
    r = _run(box)
    assert r.returncode == 1 and "not 'main'" in r.stderr


def test_a_diverged_checkout_is_refused_rather_than_merged(box):
    """--ff-only. This must be incapable of inventing a tree that exists nowhere else — an unattended
    merge commit on a capture box is a state no one can reproduce or review."""
    (box["repo"] / "LOCAL").write_text("local commit\n")
    _git(box["repo"], "add", "LOCAL")
    _git(box["repo"], "commit", "-qm", "local")
    _advance(box)
    r = _run(box)
    assert r.returncode == 1 and "fast-forward" in r.stderr


# ---------------------------------------------------------------- the recording interlock


def test_it_DEFERS_while_a_device_is_recording(box):
    """The whole reason the interlock exists. New code is on disk and must stay unused until morning."""
    _advance(box)
    _write_status(box["status"], {"Ring": True})
    r = _run(box)
    assert r.returncode == 0, r.stderr  # deferring is this script WORKING, not failing
    assert "deferred" in r.stdout
    assert not box["called"].exists(), "restarted mid-recording"


def test_it_restarts_when_the_box_is_idle(box):
    _advance(box)
    r = _run(box)
    assert r.returncode == 0, r.stderr
    assert box["called"].read_text().strip().endswith("restart")


def test_a_MISSING_status_json_defers_and_does_not_assume_idle(box):
    """Absence of evidence. The cost of guessing wrong is a destroyed night; the cost of waiting is one
    hour."""
    _advance(box)
    box["status"].unlink()
    r = _run(box)
    assert not box["called"].exists()
    assert "refusing to restart blind" in r.stderr and r.returncode == 1


def test_a_STALE_status_json_defers(box):
    """capture.py rewrites it every 10 s unconditionally, so stale means the daemon is not running —
    and a daemon whose state we cannot see is one we must not interrupt."""
    _advance(box)
    _write_status(box["status"], {"Ring": False}, age=3600)
    r = _run(box)
    assert not box["called"].exists()
    assert "old" in r.stderr and r.returncode == 1


def test_a_MALFORMED_status_json_defers(box):
    _advance(box)
    box["status"].write_text("{not json")
    r = _run(box)
    assert not box["called"].exists() and r.returncode == 1


def test_a_daemon_that_does_not_publish_recording_defers_rather_than_reading_connected(box):
    """THE POINT OF §3. An older daemon publishes `connected` and not `recording`. Falling back to
    `connected` is precisely the 2026-07-29 failure — an unbonded H10 reads connected=True inside each
    doomed 1-2 s connect, so a fallback would restart mid-night on a flapping bond. A missing key must
    therefore read as UNKNOWN, never as idle and never as a reason to consult a weaker field."""
    _advance(box)
    _write_status(box["status"], {"Ring": False}, publish=False)
    r = _run(box)
    assert not box["called"].exists()
    assert "does not publish" in r.stderr and r.returncode == 1


def test_a_per_device_recording_wins_over_a_false_top_level_flag(box):
    """The top-level flag is a convenience; the per-device map is the evidence. If they disagree the
    safe reading is the one that blocks."""
    _advance(box)
    _write_status(box["status"], {"Ring": True}, top=False)
    r = _run(box)
    assert not box["called"].exists() and "deferred" in r.stdout


# ---------------------------------------------------------------- the no-op and the reporting path


def test_an_up_to_date_box_does_nothing_and_says_so_quietly(box):
    r = _run(box)
    assert r.returncode == 0 and "nothing to do" in r.stdout
    assert not box["called"].exists(), "restarted a daemon that had no new code to run"


def test_a_failed_restart_is_reported_as_a_failure(box):
    """New code on disk plus the old process still serving it is the EXACT state this script exists to
    prevent, so it must never exit 0 there."""
    _advance(box)
    box["helper"].write_text("#!/usr/bin/env bash\nexit 1\n")
    box["helper"].chmod(0o755)
    r = _run(box)
    assert r.returncode == 1 and "restart FAILED" in r.stderr


def test_a_missing_restart_helper_is_fatal_once_new_code_is_on_disk(box):
    _advance(box)
    box["helper"].unlink()
    r = _run(box)
    assert r.returncode == 1 and "cannot complete the deploy" in r.stderr


def test_it_REPORTS_etc_drift_and_never_installs_it(box):
    """§2's boundary, asserted. The checker is invoked without --install; a drifted /etc must make the
    run visible (nonzero → `systemctl --failed`) without this unprivileged timer writing to /etc."""
    _upstream_checker(box, '#!/usr/bin/env bash\necho "ARGS:[$*]"\necho "tepna-clock.sh STALE"\nexit 1\n')
    r = _run(box)
    assert r.returncode == 1
    assert "is not installed" in r.stderr and "a HUMAN must run" in r.stderr
    assert "ARGS:[]" in r.stderr, "the updater passed --install; it must never write /etc"


def _sysfiles(box, rc):
    """A stand-in drift installer that records its argv and exits `rc`."""
    box["sysfiles"].write_text(f'#!/usr/bin/env bash\necho "SYSFILES:[$*]"\nexit {rc}\n')
    box["sysfiles"].chmod(0o755)


def test_drift_is_INSTALLED_through_the_sysfiles_helper_and_the_run_is_green(box):
    """Owner ruling 2026-10-12, option A: the helper installs from GitHub, so a cleared drift is not a
    failure. The checkout's own checker still never sees `--install`."""
    _upstream_checker(box, '#!/usr/bin/env bash\necho "ARGS:[$*]"\nexit 1\n')
    _sysfiles(box, 0)
    r = _run(box)
    assert r.returncode == 0, r.stderr
    assert "installed from GitHub" in r.stdout and "SYSFILES:[install]" in r.stdout
    assert "a HUMAN must run" not in r.stderr and "--install" not in r.stdout + r.stderr


def test_a_sysfiles_helper_that_does_not_clear_the_drift_fails_the_run_and_shows_both_reports(box):
    _upstream_checker(box, '#!/usr/bin/env bash\necho "tepna-clock.sh STALE"\nexit 1\n')
    _sysfiles(box, 1)
    r = _run(box)
    assert r.returncode == 1
    assert "did not clear it" in r.stderr and "a HUMAN must run" in r.stderr
    assert "tepna-clock.sh STALE" in r.stderr and "SYSFILES:[install]" in r.stderr


def test_a_failed_reload_fails_the_run_and_does_not_ask_for_another_install(box):
    """The files agree after the install, so a second `--install` has nothing to do and reloads nothing."""
    _upstream_checker(box, '#!/usr/bin/env bash\necho "tepna-fold.timer STALE"\nexit 1\n')
    _sysfiles(box, 3)
    r = _run(box)
    assert r.returncode == 1
    assert "a reload FAILED" in r.stderr and "SYSFILES:[install]" in r.stderr
    assert "did not clear it" not in r.stderr and "--install" not in r.stderr


def test_no_drift_never_calls_the_sysfiles_helper(box):
    _upstream_checker(box, "#!/usr/bin/env bash\nexit 0\n")
    _sysfiles(box, 0)
    r = _run(box)
    assert r.returncode == 0 and "SYSFILES" not in r.stdout + r.stderr


def test_drift_does_not_prevent_the_restart(box):
    """Config drift and stale code are independent axes. A box with drifted /etc still benefits from
    running the current daemon, so the report must not become a blocker."""
    _upstream_checker(box, "#!/usr/bin/env bash\nexit 1\n")
    _advance(box)
    r = _run(box)
    assert box["called"].read_text().strip().endswith("restart")
    assert r.returncode == 1, "drift must still be visible"


def _unit_installer(box, rc=0, text="new"):
    """An installer that writes the daemon unit, then exits `rc`."""
    box["sysfiles"].write_text(f"#!/usr/bin/env bash\necho {text} > {box['unit']}\nexit {rc}\n")
    box["sysfiles"].chmod(0o755)


def _late_unit_install(box):
    """The merge tick restarts the daemon while the install fails; the unit is still the old one."""
    box["unit"].write_text("old\n")
    _upstream_checker(box, f"#!/usr/bin/env bash\ngrep -q new {box['unit']}\n")
    _advance(box)
    _sysfiles(box, 1)
    r = _run(box)
    assert r.returncode == 1 and box["called"].exists()
    assert not box["unit_owed"].exists(), "nothing was installed, so no unit restart is owed"
    box["called"].unlink()
    _unit_installer(box)


def test_a_LATE_unit_install_restarts_the_daemon_ONCE(box):
    """🔴 The commits are equal by then, so the content gate sees no debt. The daemon kept its old unit
    settings, the run exited 0, and nothing said so."""
    _late_unit_install(box)
    r = _run(box)
    assert r.returncode == 0, r.stderr
    assert "restart OWED — tepna-capture.service changed" in r.stdout
    assert box["called"].read_text().split() == ["restart"]
    assert not box["unit_owed"].exists()
    box["called"].unlink()
    r = _run(box)
    assert "OWED" not in r.stdout and not box["called"].exists(), "the debt is paid once"


def test_a_late_unit_install_DEFERS_while_recording_and_the_pending_tick_takes_it(box):
    _late_unit_install(box)
    _write_status(box["status"], {"Ring": True})
    r = _run(box)
    assert "deferred — a device is recording" in r.stdout and not box["called"].exists()
    assert box["unit_owed"].exists()
    _run(box, "--pending-only")
    assert not box["called"].exists() and _defer_state(box)[0] == 2, "one streak, not two"
    _write_status(box["status"], {"Ring": False})
    r = _run(box, "--pending-only")
    assert "daemon restarted" in r.stdout and box["called"].read_text().split() == ["restart"]
    assert not box["unit_owed"].exists() and not box["defers"].exists()


def test_a_unit_debt_survives_the_CONTENT_GATE_and_reports_a_docs_advance_once(box):
    """A docs-only advance cancels a CODE debt. It must not cancel the unit debt or end its streak."""
    _late_unit_install(box)
    _write_status(box["status"], {"Ring": True})
    _run(box)
    _advance(box, "docs/x.md")
    first = _run(box)
    assert "no capture-host/ change" in first.stdout and "deferred" in first.stdout
    assert "the deferral streak is over" not in first.stdout
    second = _run(box)
    assert "no capture-host/ change" not in second.stdout and "deferred" in second.stdout
    assert _defer_state(box)[0] == 3 and box["unit_owed"].exists()


def test_an_install_that_FAILED_after_it_wrote_the_unit_still_owes_the_restart(box):
    _late_unit_install(box)
    _unit_installer(box, rc=1)
    r = _run(box)
    assert r.returncode == 1 and box["called"].read_text().split() == ["restart"]


def test_an_install_of_ANOTHER_file_owes_no_restart(box):
    """The control. Most installs do not touch the daemon unit."""
    _late_unit_install(box)
    _sysfiles(box, 0)
    r = _run(box)
    assert "installed from GitHub" in r.stdout
    assert "OWED" not in r.stdout and not box["called"].exists()


def test_an_UNWRITABLE_or_UNCLEARABLE_unit_mark_warns_and_the_restart_still_happens(box, tmp_path):
    _late_unit_install(box)
    r = _run(box, TEPNA_UNIT_OWED_MARK=str(tmp_path / "no-such-dir" / "owed"))
    assert "could not record the owed unit restart" in r.stderr and box["called"].exists()
    held = _mkdir(tmp_path / "a-directory")
    r = _run(box, TEPNA_UNIT_OWED_MARK=str(held))
    assert "could not clear the owed unit restart" in r.stderr


def test_a_failed_restart_keeps_the_unit_debt(box):
    _late_unit_install(box)
    good = box["helper"].read_text()
    box["helper"].write_text("#!/usr/bin/env bash\nexit 1\n")
    assert _run(box).returncode == 1 and box["unit_owed"].exists()
    box["helper"].write_text(good)
    assert "daemon restarted" in _run(box, "--pending-only").stdout and not box["unit_owed"].exists()


def test_a_unit_restart_WAITS_for_the_reload(box):
    """🔴 Until systemd reloads, a restart starts the OLD unit again. It must not pay the debt."""
    _late_unit_install(box)
    box["reload_owed"].write_text("")
    r = _run(box)
    assert "waits — systemd has not reloaded" in r.stdout
    assert not box["called"].exists() and box["unit_owed"].exists()
    r = _run(box, "--pending-only")
    assert r.stdout == "" and not box["called"].exists(), "no line each 2 minutes"
    _advance(box)  # new code restarts the daemon, but still on the old unit
    _run(box)
    assert box["called"].exists() and box["unit_owed"].exists()
    box["called"].unlink()
    box["reload_owed"].unlink()
    assert "daemon restarted" in _run(box, "--pending-only").stdout and not box["unit_owed"].exists()


def test_an_ABSENT_helper_script_gets_one_warning_line_each_and_does_not_fail_the_run(box):
    r = _run(box)
    assert r.returncode == 0
    lines = r.stderr.splitlines()
    assert len(lines) == 2
    assert "sync-apps.sh is absent" in lines[0] and "check-system-files.sh is absent" in lines[1]


def test_a_missing_git_checkout_is_fatal(box, tmp_path):
    r = _run(box, TEPNA_REPO_DIR=str(tmp_path / "nope"))
    assert r.returncode == 1 and "no git checkout" in r.stderr


# ---------------------------------------------------------------- the consecutive-failure counter
#
# VIGIL-AUTO-UPDATE-FOLLOWUPS §5. `systemctl status` shows `failed` identically for "failed once and
# recovered" and "failing every tick since Tuesday" — measured, the latter ran 30 events over 9.3 h and
# nobody noticed. These pin the distinction, not merely the existence of a counter.


def _fail(box, tmp_path):
    """A repeatable failure that goes through `die`: no checkout at the configured path."""
    return _run(box, TEPNA_REPO_DIR=str(tmp_path / "nope"))


def test_a_FIRST_failure_records_the_streak_but_reports_no_count(box, tmp_path):
    """One failure is already visible in `systemctl status`. Announcing "1 in a row" on every isolated
    blip is how a new signal becomes noise that gets ignored — which is the failure being fixed, not a
    fix for it. The marker is still written, because the NEXT tick needs it."""
    r = _fail(box, tmp_path)
    assert r.returncode == 1
    assert "IN A ROW" not in r.stderr
    assert box["fails"].read_text().split()[0] == "1"


def test_a_SECOND_consecutive_failure_names_the_streak(box, tmp_path):
    _fail(box, tmp_path)
    r = _fail(box, tmp_path)
    assert r.returncode == 1
    assert "failure 2 IN A ROW" in r.stderr
    assert box["fails"].read_text().split()[0] == "2"


def _alerts(box):
    return box["alert_calls"].read_text().splitlines() if box["alert_calls"].exists() else []


def test_a_PENDING_tick_between_two_failures_does_not_clear_the_streak(box, tmp_path):
    """🔴 The box runs `--pending-only` every 2 minutes and the full tick every hour. The pending tick does
    not fetch or install, so its exit 0 is no evidence that the failed step works again. It cleared the
    mark each time, so the hourly run never got to failure 2 and the phone alert could not be sent."""
    _fail(box, tmp_path)
    p = _run(box, "--pending-only")
    assert p.returncode == 0
    assert "recovered" not in p.stdout, "nothing that failed was tried again"
    r = _fail(box, tmp_path)
    assert "failure 2 IN A ROW" in r.stderr
    assert box["fails"].read_text().split()[0] == "2"
    assert len(_alerts(box)) == 1
    # The latch is the other half: a pending tick after the alert must not send "back".
    _run(box, "--pending-only")
    assert len(_alerts(box)) == 1


def test_a_tick_that_finds_the_LOCK_BUSY_does_not_clear_the_streak(box, tmp_path):
    """It exits 0 before it does any work, so it is no evidence of a recovery either."""
    _fail(box, tmp_path)
    with open(box["lock"], "w") as held:
        fcntl.flock(held, fcntl.LOCK_EX)
        r = _run(box)
    assert r.returncode == 0 and "holds the lock" in r.stdout
    assert "recovered" not in r.stdout
    assert box["fails"].read_text().split()[0] == "1"


def test_a_pending_tick_that_FAILS_counts_in_the_streak(box, tmp_path):
    """A restart that fails is a true fault, whichever tick meets it (Tern, board #23835)."""
    _advance(box)
    box["status"].write_text("{not json")
    assert _run(box).returncode == 1
    r = _run(box, "--pending-only")
    assert r.returncode == 1 and "failure 2 IN A ROW" in r.stderr


def _stopped(box, tmp_path, *mode, **env):
    """Run the updater, and stop it as systemd does at its time limit: SIGTERM to the whole group.

    Each case hangs in a child that writes `hung` first, so the signal always finds the script there."""
    real = subprocess.run

    def spawn(cmd, capture_output, text, env):
        proc = subprocess.Popen(
            cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=text, env=env, start_new_session=True
        )
        for _ in range(600):
            if (tmp_path / "hung").exists() or proc.poll() is not None:
                break
            time.sleep(0.05)
        os.killpg(proc.pid, signal.SIGTERM)
        out, err = proc.communicate(timeout=30)
        return subprocess.CompletedProcess(cmd, proc.returncode, out, err)

    subprocess.run = spawn
    try:
        return _run(box, *mode, **env)
    finally:
        subprocess.run = real


def _hanger(path, tmp_path):
    path.write_text(f"#!/bin/sh\ntouch {tmp_path / 'hung'}\nexec sleep 60\n")
    path.chmod(0o755)
    return path


def test_a_FETCH_that_systemd_stops_is_a_failure_in_the_streak(box, tmp_path):
    """🔴 Bash runs the EXIT trap on SIGTERM with the exit code of the last command that ended, and that
    was 0. Three runs in a row that hung to the limit left no streak and no alert."""
    box["fails"].write_text(f"2 {int(time.time()) - 7200}\n")
    hang = _hanger(tmp_path / "upload-pack", tmp_path)
    _git(box["repo"], "config", "remote.origin.uploadpack", str(hang))
    r = _stopped(box, tmp_path)
    assert (tmp_path / "hung").exists() and r.returncode == 143
    assert box["fails"].read_text().split()[0] == "3"
    assert "failure 3 IN A ROW" in r.stderr
    assert [a.split()[3] for a in _alerts(box)] == ["lost"]


def test_a_RESTART_that_systemd_stops_never_reads_as_a_recovery(box, tmp_path):
    """The full run had reached its restart, so the false 0 also passed the FULL_RUN test: it printed
    "recovered", sent `back` and cleared the streak, for a unit that systemd had marked failed."""
    box["fails"].write_text(f"2 {int(time.time()) - 7200}\n")
    (tmp_path / "update-fails.alerted").write_text("")
    _advance(box)
    _hanger(box["helper"], tmp_path)
    r = _stopped(box, tmp_path)
    assert (tmp_path / "hung").exists() and r.returncode == 143
    assert "recovered" not in r.stdout and _alerts(box) == []
    assert box["fails"].read_text().split()[0] == "3"
    assert (tmp_path / "update-fails.alerted").exists()


def test_a_run_that_HELD_its_pull_does_not_clear_the_streak(box, tmp_path):
    _fail(box, tmp_path)
    _advance(box)
    with _folding(box) as mark:
        r = _run(box, TEPNA_FOLD_RUN_MARK=str(mark))
    assert r.returncode == 0 and "a fold is running" in r.stdout
    assert "recovered" not in r.stdout and box["fails"].read_text().split()[0] == "1"


def test_a_FULL_run_that_succeeds_still_clears_the_streak_and_says_so_once(box, tmp_path):
    """The control. A streak that nothing clears would be the opposite fault."""
    _fail(box, tmp_path)
    _fail(box, tmp_path)
    assert len(_alerts(box)) == 1
    r = _run(box)
    assert r.returncode == 0 and "recovered after 2 consecutive" in r.stdout
    assert not box["fails"].exists()
    assert len(_alerts(box)) == 2, "one lost, one back"
    _run(box)
    assert len(_alerts(box)) == 2


def test_the_streak_counts_a_NON_die_failure_too(box):
    """🔴 THE LOAD-BEARING CASE. The script ends `exit "$drifted"`, so it can leave the unit `failed`
    without calling `die` — and that path ("cannot establish whether the box is recording") is the one
    that can persist for a whole night. A counter hung off `die` would miss exactly the longest
    outages, which is the opposite of the point."""
    _advance(box)
    box["status"].write_text("{not json")
    first = _run(box)
    assert first.returncode == 1 and "ERROR" not in first.stderr, "this path must not reach die()"
    second = _run(box)
    assert "failure 2 IN A ROW" in second.stderr


def test_the_FIRST_failure_time_is_carried_across_the_streak(box, tmp_path):
    """ "Since when" is the whole question. If each tick restamped the marker the answer would always be
    "since a moment ago" — true of the tick and false of the outage.

    ⚠️ The marker is SEEDED old rather than built by looping `_fail`. Four real runs complete inside one
    wall-clock second, so a restamping bug writes a byte-identical value and the looping version of this
    test passed against it — verified by mutation, it caught nothing. Seeding is what gives the
    assertion any resolution, and it reproduces the shape actually measured on the box: a streak that
    had been running for most of a night."""
    long_ago = int(time.time()) - (9 * 3600)
    box["fails"].write_text(f"29 {long_ago}\n")
    r = _fail(box, tmp_path)
    n, still = box["fails"].read_text().split()
    assert (n, int(still)) == ("30", long_ago)
    assert "failure 30 IN A ROW, spanning 9h0m" in r.stderr


def test_the_recovery_line_reports_the_span_of_a_long_outage(box):
    """The 2026-08-04 event: 30 consecutive failures across 9.3 h. Seeded for the same reason as above —
    this is the line that would have made it visible, so it is the one worth pinning against real
    numbers rather than against a streak two seconds long."""
    box["fails"].write_text(f"30 {int(time.time()) - (9 * 3600 + 1200)}\n")
    r = _run(box)
    assert r.returncode == 0
    assert "recovered after 30 consecutive failed run(s) spanning 9h20m" in r.stdout
    assert not box["fails"].exists()


def test_a_success_after_failures_reports_the_recovery_and_clears_the_marker(box, tmp_path):
    """The other half of the ask: whoever reads the journal AFTER an outage needs its length, and by
    then every failing tick is behind them."""
    _fail(box, tmp_path)
    _fail(box, tmp_path)
    r = _run(box)
    assert r.returncode == 0
    assert "recovered after 2 consecutive failed run(s)" in r.stdout
    assert not box["fails"].exists()


def test_a_healthy_run_emits_NO_stderr_NOISE(box):
    """🔴 REGRESSION, observed in production. The marker is ABSENT on every healthy run, because a
    success clears it — so the absent-file path is the common path, not the edge case.

    `read ... < "$FAIL_MARK" 2>/dev/null` does not cover it: the shell performs the `<` redirection
    BEFORE running `read`, so a missing file is the SHELL's failure on the SHELL's stderr, which a
    redirect attached to the command cannot suppress. Measured on vigil 2026-09-03 20:25:05 — every
    successful update tick logged `No such file or directory` into the journal of the unit this
    counter exists to make legible, i.e. the fix for silent failure was manufacturing false errors.

    The earlier happy-path test asserted only that the RIGHT strings appear on stdout; nothing
    asserted that nothing EXTRA appears on stderr, which is why a clean suite shipped this."""
    _upstream_sync_stub(box, box["repo"].parent / "synced", check_exit=0)
    _upstream_checker(box, "#!/usr/bin/env bash\nexit 0\n")
    r = _run(box)
    assert r.returncode == 0
    assert "No such file or directory" not in r.stderr
    assert r.stderr == "", f"a healthy run must be silent on stderr; got {r.stderr!r}"


def test_a_quiet_success_says_nothing_extra(box):
    """Guards the regression that would make this unreadable: a line on every one of the ~300 healthy
    ticks per month would bury the 38 that matter."""
    r = _run(box)
    assert r.returncode == 0 and "recovered" not in r.stdout


def test_a_MALFORMED_marker_reads_as_no_streak_and_never_blocks_the_update(box):
    """This is an observability aid. It must never become the reason the box stops updating."""
    box["fails"].write_text("garbage not a count\n")
    r = _run(box)
    assert r.returncode == 0 and not box["fails"].exists()


def test_an_UNWRITABLE_marker_warns_and_does_not_change_the_verdict(box, tmp_path):
    """Same degradation the deployed-SHA marker learned the hard way — that one was silently inert for
    weeks because /run was root-owned. A marker that cannot be written warns; the run's own verdict is
    untouched, and it is still 1 for the reason it was already 1."""
    r = _run(box, TEPNA_REPO_DIR=str(tmp_path / "nope"), TEPNA_FAIL_MARK=str(tmp_path / "no-such-dir" / "fails"))
    assert r.returncode == 1
    assert "no git checkout" in r.stderr
    assert "could not record the failure streak" in r.stderr


# ---------------------------------------------------------------- the privilege surface


def test_the_updater_has_no_privileged_command_outside_the_seam():
    """The escalation surface must stay exactly one line wide.

    This script is the only unattended thing on the box that can reach root, and it does so through a
    single named seam so a test can substitute it. If a direct `systemctl`, `install`, `udevadm` or a
    bare `sudo` ever appears, the sandbox every test in this file relies on is silently gone — and so is
    the §2 boundary, which is the argument for the design in the first place."""
    body = open(UPD, encoding="utf-8").read()
    code = "\n".join(l for l in body.splitlines() if not l.lstrip().startswith("#"))
    for bad in ("systemctl", "udevadm", "install -", "mount ", "chown", "chmod"):
        assert bad not in code, f"{bad!r} appears outside the seam — privilege must go through $RESTART_SH"
    assert 'read -r -a SUDO <<<"${TEPNA_SUDO:-sudo -n}"' in body, "the substitutable seam is gone"
    assert code.count("sudo") == 1, "sudo must appear exactly once, as the seam default"


def test_the_updater_never_moves_a_ref_or_discards_a_tree():
    """CLAUDE.md §2 and §2b, enforced on the one script that runs git with nobody watching. A reset,
    clean, stash or update-ref here would destroy work whose only copy is on the box, at 3 a.m."""
    import re

    code = "\n".join(l for l in open(UPD, encoding="utf-8").read().splitlines() if not l.lstrip().startswith("#"))
    # The VERBS actually invoked, not any appearance of the word — "no git checkout at $REPO_DIR" is an
    # error message, and a substring scan that fails on it is a test that will be edited to shut it up.
    verbs = set(re.findall(r"\bgit\s+(?:--\S+\s+)*-C\s+\S+\s+(?:-c\s+\S+\s+)*([a-z-]+)", code))
    assert verbs, "the scan found no git invocations — it has stopped working"
    # `diff` is read-only: it is how the content gate asks whether the daemon's code moved (§5b).
    # `count-objects` is read-only. `gc` packs the store, and may drop nothing (step 6).
    assert verbs <= {"status", "rev-parse", "fetch", "merge", "diff", "count-objects", "gc", "config"}, (
        f"unattended git verbs are {sorted(verbs)} — reset/clean/stash/checkout/push/update-ref would "
        f"destroy work whose only copy is on the box, at 3 a.m. (CLAUDE.md §2, §2b)"
    )
    assert "--ff-only" in code
    assert re.findall(r"\bgc .*", code) and all("--no-prune" in g for g in re.findall(r"\bgc --auto.*", code))
    # `config` may only read.
    assert all(" --get " in g for g in re.findall(r"\bgit\s+-C\s+\S+\s+config .*", code))
    assert "--prune=" not in code and "pruneExpire" not in code


# ---------------------------------------------------------------- the published predicate (§3)


def _cap():
    import capture

    return capture


def test_publish_recording_stamps_every_device_and_returns_whether_any_is():
    c = _cap()
    c.STATUS["devices"] = {"A": {"connected": True}, "B": {"connected": True}}
    c._LAST_DATA.clear()
    c._LAST_DATA["A"] = 1000.0  # streamed 1 s ago
    assert c.publish_recording(1001.0, 120.0) is True
    assert c.STATUS["devices"]["A"]["recording"] is True
    assert c.STATUS["devices"]["B"]["recording"] is False, "B has never streamed — that is not recording"


def test_a_LINKED_but_SILENT_device_is_not_recording():
    """The 2026-07-29 H10: connected=True inside each doomed connect, not one byte written. This is the
    distinction the whole interlock rests on, asserted at the level that publishes it."""
    c = _cap()
    c.STATUS["devices"] = {"H10": {"connected": True}}
    c._LAST_DATA.clear()
    assert c.publish_recording(500.0, 120.0) is False
    assert c.STATUS["devices"]["H10"]["recording"] is False


def test_data_older_than_the_grace_stops_counting_as_recording():
    c = _cap()
    c.STATUS["devices"] = {"A": {"connected": True}}
    c._LAST_DATA.clear()
    c._LAST_DATA["A"] = 0.0
    assert c.publish_recording(119.0, 120.0) is True
    assert c.publish_recording(121.0, 120.0) is False


def test_a_disconnected_device_is_never_recording_however_recent_its_data():
    c = _cap()
    c.STATUS["devices"] = {"A": {"connected": False}}
    c._LAST_DATA.clear()
    c._LAST_DATA["A"] = 1000.0
    assert c.publish_recording(1000.5, 120.0) is False


def test_publish_recording_on_an_empty_device_map_is_idle_not_an_error():
    c = _cap()
    c.STATUS["devices"] = {}
    assert c.publish_recording(1.0, 120.0) is False


def _exec_start_targets():
    """(unit, repo-relative script) for every ExecStart= that exec's a repo file DIRECTLY.

    A leading interpreter (`ExecStart=/bin/bash <script>`) is NOT a direct exec — the kernel exec's the
    interpreter and the script is just an argument, so it needs no exec bit. Only the first token counts.
    """
    out = []
    for sub in ("systemd", "deploy"):
        d = os.path.join(HERE, sub)
        if not os.path.isdir(d):
            continue
        for name in sorted(os.listdir(d)):
            if not name.endswith(".service"):
                continue
            for line in open(os.path.join(d, name), encoding="utf-8"):
                line = line.strip()
                if not line.startswith("ExecStart="):  # a commented-out alternative is not a unit's exec
                    continue
                tok = line[len("ExecStart=") :].split()
                if not tok:
                    continue
                target = tok[0].lstrip("-@+!")  # systemd's exec-prefix chars
                if not target.startswith(DEPLOY_ROOT):
                    continue  # /usr/bin/caddy — outside the deploy tree, not ours to chmod
                rel = os.path.relpath(target, DEPLOY_ROOT)
                # The VENV INTERPRETER is named by ExecStart= but is not a repo script: it is gitignored,
                # has no committed mode, and is not ours to chmod. It lives UNDER DEPLOY_ROOT
                # (`/opt/tepna/capture-host/.venv/bin/python`), so the prefix test above never excluded it
                # — the comment there used to say it did. What actually excluded it was `.venv/` being
                # ABSENT, which is true in CI and false on any box using the documented
                # `.venv/bin/python -m pytest` runner. So this gate passed in CI and failed for every
                # developer, on `main`, with the assertion pointing at the interpreter instead of a script.
                if rel.split(os.sep)[0] == ".venv":
                    continue
                if os.path.isfile(os.path.join(HERE, rel)):
                    out.append((f"{sub}/{name}", rel))
    return out


def test_a_unit_that_directly_execs_a_repo_script_requires_the_exec_bit():
    """systemd's ExecStart= is an execve, and execve on a 0644 file is 203/EXEC.

    THIS IS THE GAP THAT SHIPPED THE TIMER DEAD. Every other test in this file drives the updater as
    `subprocess.run(["bash", UPD])`, which runs happily at mode 0644 — so 327 lines of green tests said
    the updater worked while `tepna-update.timer` had never once executed on the real box. Measured
    2026-08-04 on vigil: `Failed at step EXEC spawning /opt/tepna/capture-host/tepna-update.sh:
    Permission denied`, hourly, silently, with the suite passing.

    The mode is asserted through GIT, not the filesystem: the box is a clone, so the committed mode is
    what actually lands there. A local `chmod +x` that git never records would leave the box broken and
    this test green — the same shape of lie all over again.
    """
    targets = _exec_start_targets()
    assert targets, "no direct-exec ExecStart= found — the scan broke, not the units"
    for unit, rel in targets:
        mode = subprocess.run(["git", "-C", HERE, "ls-files", "-s", rel], capture_output=True, text=True).stdout.split()
        assert mode, f"{rel} (from {unit}) is not tracked by git"
        assert mode[0] == "100755", (
            f"{unit} directly exec's {rel}, which is committed {mode[0]}. systemd will fail 203/EXEC. "
            f"Fix with: git update-index --chmod=+x capture-host/{rel}"
        )


def test_the_exec_scan_ignores_the_venv_interpreter_even_when_it_exists(tmp_path, monkeypatch):
    """The venv python IS under DEPLOY_ROOT, so the prefix filter never excluded it — only its ABSENCE
    did, and it is absent exactly in CI and present exactly on a developer box running the documented
    `.venv/bin/python -m pytest`. That made this file's exec-bit gate green in CI and RED on `main` for
    every developer, blaming an interpreter that is gitignored by design.

    This test builds the developer's situation on purpose: a unit naming the venv interpreter, WITH that
    interpreter present on disk. The scan must return the script it exec's directly and nothing else."""
    (tmp_path / "systemd").mkdir()
    (tmp_path / ".venv" / "bin").mkdir(parents=True)
    (tmp_path / ".venv" / "bin" / "python").write_text("#!/bin/sh\n")  # the interpreter EXISTS
    (tmp_path / "tepna-update.sh").write_text("#!/bin/bash\n")
    (tmp_path / "systemd" / "a.service").write_text(
        f"[Service]\nExecStart={DEPLOY_ROOT}/.venv/bin/python capture.py --config x.yaml\n"
    )
    (tmp_path / "systemd" / "b.service").write_text(f"[Service]\nExecStart={DEPLOY_ROOT}/tepna-update.sh\n")

    monkeypatch.setitem(globals(), "HERE", str(tmp_path))
    got = _exec_start_targets()

    assert ("systemd/b.service", "tepna-update.sh") in got, "a direct-exec repo script must still be found"
    assert not [r for _u, r in got if r.split(os.sep)[0] == ".venv"], (
        "the venv interpreter is not a repo script — it is gitignored and has no committed mode"
    )


# ── a deferred restart is a DEBT, and it must survive the tick that could not pay it ──────────────
# Measured on vigil 2026-08-30: merged-and-deferred at 00:27 and 01:31, then ten consecutive ticks
# reporting "up to date — nothing to do" while the daemon served the pre-merge build. The deferral
# branch's comment promised "the next tick will take it once the night ends"; the next tick had no way
# to know anything was owed, because the only record of it was a shell variable from the previous run.
def _head(box):
    return _git(box["repo"], "rev-parse", "HEAD").stdout.strip()


def test_THE_DEFERRED_RESTART_IS_TAKEN_ON_THE_NEXT_IDLE_TICK(box):
    _advance(box)
    _write_status(box["status"], {"Ring": True})  # recording — the merge lands, restart defers
    r1 = _run(box)
    assert "deferred" in r1.stdout, r1.stdout
    assert not box["called"].exists(), "restarted while a device was recording"

    _write_status(box["status"], {"Ring": False})  # the night ends; nothing new upstream
    r2 = _run(box)
    assert "OWED" in r2.stdout, f"the outstanding restart evaporated: {r2.stdout}"
    assert box["called"].read_text().strip() == "restart", "the deferred restart was never taken"


def test_A_SECOND_DEFERRAL_DOES_NOT_MARK_THE_DEBT_PAID(box):
    # The trap inside the fix: on a repeat deferral nothing merged, so `before` equals `after`, and
    # recording `before` would write the DISK sha and silently clear the debt — the same bug one level
    # down. What must be recorded is what the DAEMON is on.
    _advance(box)
    old = _head(box)
    _write_status(box["status"], {"Ring": True})
    _run(box)  # merge + defer
    r2 = _run(box)  # still recording — defer again
    assert "deferred" in r2.stdout
    assert box["mark"].read_text().strip() == old, "the marker moved to the disk sha while deferring"

    _write_status(box["status"], {"Ring": False})
    _run(box)
    assert box["called"].read_text().strip() == "restart", "the debt was lost on the second deferral"


def test_A_SUCCESSFUL_RESTART_RECORDS_WHAT_THE_DAEMON_IS_NOW_ON(box):
    _advance(box)
    _run(box)
    assert box["mark"].read_text().strip() == _head(box)
    # ...and a later tick with nothing new must NOT restart again.
    box["called"].unlink()
    r = _run(box)
    assert "nothing to do" in r.stdout
    assert not box["called"].exists(), "restarted a daemon that was already on the checkout"


def test_NO_MARKER_AFTER_A_BOOT_MEANS_THE_DAEMON_IS_ON_HEAD(box):
    # /run is cleared on boot, and after a boot the daemon started on whatever was checked out. An
    # absent marker must therefore mean "current", not "unknown, restart to be safe" — otherwise every
    # box reboots into one gratuitous restart.
    assert not box["mark"].exists()
    r = _run(box)
    assert "nothing to do" in r.stdout
    assert not box["called"].exists()


def test_A_STALE_MARKER_FROM_AN_OUTSIDE_RESTART_COSTS_ONE_RESTART_NOT_A_LOOP(box):
    # The watchdog restarts the daemon for its own reasons and does not write this marker, so the marker
    # can claim an older sha than the daemon truly runs. The consequence must be bounded: one redundant
    # restart into identical code, then quiet — never a restart every tick.
    _advance(box)
    box["mark"].write_text("0" * 40 + "\n")
    _run(box)
    assert box["called"].read_text().strip() == "restart"
    box["called"].unlink()
    r2 = _run(box)
    assert "nothing to do" in r2.stdout, r2.stdout
    assert not box["called"].exists(), "a stale marker caused a restart loop"


# ── the CONTENT gate: a sha that moved is not code that moved ─────────────────────────────────────
# Measured on vigil 2026-09-05 13:40:45: a restart to deploy `93a17e27`, a docs-only commit, dropped
# every live BLE link and re-ran bonding for a daemon whose code had not changed by one byte
# (VIGIL-BLUETOOTH-ADVERSARIAL-AUDIT-2026-09-05 C4, §6.3). The rule under test: a restart is owed iff
# the daemon's sha ≠ HEAD AND `git diff --name-only <running>..HEAD -- capture-host/` is non-empty.
def test_A_DOCS_ONLY_DEPLOY_ADVANCES_THE_MARKER_AND_DOES_NOT_RESTART(box):
    _advance(box, path="README")
    r = _run(box)
    assert r.returncode == 0, r.stderr
    assert "updated" in r.stdout, "the fast-forward itself must still happen"
    assert "no capture-host/ change" in r.stdout, r.stdout
    assert not box["called"].exists(), "restarted a daemon whose code did not change"
    assert box["mark"].read_text().strip() == _head(box), "the marker must advance, or every later tick re-asks"
    # ...and the next tick has nothing to do: the debt was never real.
    r2 = _run(box)
    assert "nothing to do" in r2.stdout and not box["called"].exists()


def test_A_CAPTURE_HOST_CHANGE_STILL_RESTARTS(box):
    """The gate removes ONE case. Every test above that restarts now goes through it, and this one
    names the contract directly so a widened path filter cannot pass unnoticed."""
    _advance(box, path="capture-host/oxyii.py")
    r = _run(box)
    assert r.returncode == 0, r.stderr
    assert box["called"].read_text().strip() == "restart"
    assert "no capture-host/ change" not in r.stdout


def test_THE_GATE_IS_COARSE_ON_PURPOSE_a_tests_only_change_restarts(box):
    """`capture-host/` is the rule, verbatim from the brief. A tests-only change restarts a daemon that
    does not import its tests — that is over-restarting, which is the SAFE direction, and it is chosen
    rather than accidental: the gate exists to remove the gratuitous case, not to be clever about the
    marginal one, and a clever filter is a filter that one day excludes a module the daemon runs."""
    _advance(box, path="capture-host/tests/test_x.py")
    _run(box)
    assert box["called"].read_text().strip() == "restart"


def test_A_DOCS_ONLY_DEPLOY_DURING_A_RECORDING_IS_NOT_A_DEFERRAL(box):
    """Nothing is owed, so nothing is deferred: the marker advances even while a device records, and
    the morning tick finds no debt. Without this the docs-only delta would sit as a phantom debt all
    night and pay itself with a gratuitous restart at dawn."""
    _advance(box, path="README")
    _write_status(box["status"], {"Ring": True})
    r = _run(box)
    assert "deferred" not in r.stdout, r.stdout
    assert box["mark"].read_text().strip() == _head(box)
    _write_status(box["status"], {"Ring": False})
    r2 = _run(box)
    assert "nothing to do" in r2.stdout and not box["called"].exists()


def test_THE_GATE_DIFFS_FROM_WHAT_THE_DAEMON_RUNS_NOT_FROM_THE_LAST_TICK(box):
    """A code change deferred overnight, then a docs-only merge on top. Diffing the LAST tick's move
    (docs-only) would read the debt as paid; the debt is the whole range from the sha the daemon is on
    to HEAD, and that range contains the code change."""
    _advance(box)  # code
    _write_status(box["status"], {"Ring": True})
    _run(box)  # merged, deferred
    _advance(box, path="README")  # docs, on top
    r2 = _run(box)  # still recording
    assert "deferred" in r2.stdout, r2.stdout
    assert "no capture-host/ change" not in r2.stdout, "the code change was diffed away"
    _write_status(box["status"], {"Ring": False})
    _run(box)
    assert box["called"].read_text().strip() == "restart", "the deferred code change was never deployed"


def test_A_MARKER_SHA_GIT_CANNOT_RESOLVE_FAILS_TOWARD_RESTART(box):
    """🔴 THE LOAD-BEARING CASE. The gate may only ever remove a restart it has PROVEN redundant. A marker
    sha git does not know (a stale marker, a rewritten history, a hand-edited file) gives NO answer, and
    no answer must fall back to the old behaviour — restart — not to "nothing changed". Planted as a
    docs-only delta on purpose: the diff alone would say skip; the unresolvable sha must override it."""
    _advance(box, path="README")
    box["mark"].write_text("0" * 40 + "\n")
    r = _run(box)
    assert box["called"].read_text().strip() == "restart", "an unknowable delta was read as 'nothing changed'"
    assert "cannot establish what changed" in r.stdout, r.stdout
    assert box["mark"].read_text().strip() == _head(box)


def test_FORCE_RESTART_BYPASSES_THE_GATE(box):
    """The operator asked for a restart, not for an opinion on whether one is needed."""
    _advance(box, path="README")
    r = _run(box, "--force-restart")
    assert r.returncode == 0, r.stderr
    assert box["called"].read_text().strip() == "restart"
    assert "no capture-host/ change" not in r.stdout


def test_NO_RESTART_MODE_DOES_NOT_REPORT_A_DOCS_ONLY_DELTA_AS_OWED(box):
    """The Deploy button branches on the RESTART-OWED token. After a docs-only fast-forward there is
    nothing to press Restart for, so the token must not appear — and the marker still advances, because
    the button's run IS the deploy."""
    _advance(box, path="README")
    r = _run(box, "--no-restart")
    assert r.returncode == 0, r.stderr
    assert "RESTART-OWED" not in r.stdout, r.stdout
    assert not box["called"].exists()
    assert box["mark"].read_text().strip() == _head(box)


def test_NO_RESTART_MODE_STILL_REPORTS_A_CODE_DELTA_AS_OWED(box):
    _advance(box)
    r = _run(box, "--no-restart")
    assert "RESTART-OWED" in r.stdout and not box["called"].exists()


# ── the default marker path must be writable by the service that writes it ────────────────────────
# 🔴 WHY THIS TEST EXISTS. Every test above passes TEPNA_DEPLOYED_MARK pointing into tmp_path, so not
# one of them ever exercised the DEFAULT — which is precisely the thing that was broken. The marker
# shipped pointing at /run/tepna-deployed-sha; `tepna-update.service` runs as `vigil` and /run is
# root-owned 0755, so the write failed on the first real deploy and the whole deferred-restart fix was
# inert. It degraded safely, which is what made it invisible: nothing broke, a fix just did not work.
#
# An injected path is the right way to test BEHAVIOUR and is structurally incapable of testing the
# default. So the default is asserted here, statically, against the directory the service demonstrably
# owns — the same one it already reads status.json out of.
def _script_default(var):
    for line in open(UPD, encoding="utf-8").read().splitlines():
        if line.startswith(var + "="):
            return line.split(":-", 1)[1].rstrip('}"')
    return None


def test_THE_MARKER_DEFAULTS_SOMEWHERE_THE_SERVICE_USER_CAN_WRITE():
    mark = _script_default("DEPLOYED_MARK")
    status = _script_default("STATUS_JSON")
    assert mark and status, "could not read the script's defaults"
    # status.json's directory is written by the daemon as `vigil` on every status tick, so its root is
    # a demonstrated-writable location rather than an assumed one.
    root = "/" + status.strip("/").split("/")[0] + "/" + status.strip("/").split("/")[1]
    assert mark.startswith(root + "/"), (
        f"the marker defaults to {mark}, which is outside {root} — the only directory this service is "
        f"known to be able to write. /run is root-owned and the service runs as vigil."
    )


def test_THE_MARKER_IS_NOT_INSIDE_THE_REPO_CHECKOUT():
    # The other half of the constraint, and it still holds: §1 refuses to update a dirty checkout, so a
    # marker inside $REPO_DIR would make the script decline to deploy anything at all.
    mark = _script_default("DEPLOYED_MARK")
    repo = _script_default("REPO_DIR")
    assert mark and repo
    assert not mark.startswith(repo.rstrip("/") + "/"), (
        f"the marker is inside {repo}; the cleanliness check would see it and refuse every update"
    )


def test_A_MARKER_THAT_CANNOT_BE_WRITTEN_WARNS_AND_DOES_NOT_ABORT_THE_DEPLOY(box, tmp_path):
    # It degraded safely on the box, and that must stay true: an unwritable marker is a lost debt
    # record, not a reason to leave new code undeployed.
    unwritable = tmp_path / "nodir" / "mark"
    _advance(box)
    r = _run(box, TEPNA_DEPLOYED_MARK=str(unwritable))
    assert box["called"].read_text().strip() == "restart", "a marker failure blocked the restart"
    assert "could not record" in (r.stdout + r.stderr), "the marker failure was silent"


# ── the DEFERRAL streak (VIGIL-AUTO-UPDATE-FOLLOWUPS §4, second box) ─────────────────────────────
# `deferred` is this script working, so it stays INFO-level prose. What it could not say is "…and it
# has been saying this since Tuesday". Measured over 13 days: 17 streaks, median 8.27 h, max 70.09 h,
# 68.6 % of the window running on-disk-but-not-loaded code. These tests are about the DISTINCTION
# between a normal night's deferral and a debt that outlived a day — flattening those is what made the
# 70 h case invisible.


def _defer_state(box):
    """`(count, first_epoch)` from the marker, or None when there is no streak."""
    if not box["defers"].exists():
        return None
    n, first = box["defers"].read_text().split()
    return int(n), int(first)


def test_a_deferral_is_COUNTED_and_stays_quiet_below_the_bar(box):
    """A normal night. The deferral line prints as it always did and NOTHING is escalated — at 4 h a
    bar would fire on 16 of 17 real streaks, which is a warning that teaches its reader to skip it."""
    _advance(box)
    _write_status(box["status"], {"Ring": True})
    r = _run(box)
    assert "deferred — a device is recording" in r.stdout
    assert "NOT LOADED" not in r.stderr, "a single night's deferral must not warn"
    assert _defer_state(box) == (1, _defer_state(box)[1])
    assert _defer_state(box)[0] == 1


def test_the_streak_ACCUMULATES_across_ticks_and_keeps_the_FIRST_timestamp(box):
    """The whole point: the debt is dated from when it was incurred, not from the latest tick. A
    streak that re-stamped `first` every time could never report a duration at all."""
    _advance(box)
    _write_status(box["status"], {"Ring": True})
    _run(box)
    first_seen = _defer_state(box)[1]
    _run(box)
    _run(box)
    assert _defer_state(box) == (3, first_seen), "count rises, the start does not move"


def test_a_debt_OLDER_THAN_THE_BAR_escalates_to_a_warning_that_names_the_span(box):
    """🔴 The 70.09 h case. Backdate the streak past the bar and the tick must say so at WARN level —
    with the span and the first-deferred stamp, so the reader learns "since when" and not "again"."""
    _advance(box)
    _write_status(box["status"], {"Ring": True})
    _run(box)
    n, _ = _defer_state(box)
    box["defers"].write_text("%d %d\n" % (n, int(time.time()) - 30 * 3600))
    r = _run(box)
    assert "NOT LOADED for 30h" in r.stderr
    assert "first deferred at" in r.stderr
    assert "an idle window was available and not taken" in r.stderr
    assert "deferred — a device is recording" in r.stdout, "the normal line is still printed"


def test_the_bar_is_CONFIGURABLE_and_the_default_does_not_fire_at_the_median_streak(box):
    """8.27 h is the MEDIAN real streak. The default bar must be silent there, or it is measuring
    "a night happened" rather than "something is wrong"."""
    _advance(box)
    _write_status(box["status"], {"Ring": True})
    _run(box)
    n, _ = _defer_state(box)
    box["defers"].write_text("%d %d\n" % (n, int(time.time()) - int(8.27 * 3600)))
    assert "NOT LOADED" not in _run(box).stderr, "the median night must not warn"
    box["defers"].write_text("%d %d\n" % (n, int(time.time()) - int(8.27 * 3600)))
    r = _run(box, TEPNA_DEFER_WARN_HOURS="4")
    assert "NOT LOADED for 8h" in r.stderr, "a box that wants a tighter bar can set one"


def test_a_RESTART_clears_the_streak_and_reports_how_long_it_ran(box):
    """The other half of the ask. Whoever reads the journal after the fact needs the duration, and by
    then every deferring tick is behind them."""
    _advance(box)
    _write_status(box["status"], {"Ring": True})
    _run(box)
    box["defers"].write_text("5 %d\n" % (int(time.time()) - 9 * 3600,))
    _write_status(box["status"], {"Ring": False})
    r = _run(box)
    assert "daemon restarted on" in r.stdout
    assert "the deferral streak is over: 5 deferral(s) spanning 9h" in r.stdout
    assert _defer_state(box) is None, "a paid debt leaves no marker"


def test_the_CONTENT_GATE_proving_a_restart_redundant_also_clears_the_streak(box):
    """§5b advances the marker without restarting when the delta is docs-only. That pays the debt just
    as truly as a restart does — leaving the streak open would keep reporting a debt that is gone.

    The state is CONSTRUCTED rather than driven, because the ordinary path cannot reach it: the content
    gate runs before the recording interlock, so a docs-only change never defers in the first place.
    What reaches it is an outstanding debt whose delta has SINCE become docs-only — a revert of the
    capture-host commit that was deferred on, or an outside restart that moved the daemon forward
    without updating the marker. Rare, and exactly why it is worth pinning: nobody will drive it by
    hand, and a stale streak here would outlive the debt it describes."""
    _advance(box)
    _write_status(box["status"], {"Ring": True})
    _run(box)
    assert _defer_state(box)[0] == 1, "the debt is real and the streak is open"
    # The daemon is now on HEAD (an outside restart), and the only new commit is docs-only.
    head = _git(box["repo"], "rev-parse", "HEAD").stdout.strip()
    box["mark"].write_text(head + "\n")
    _advance(box, path="README")
    _write_status(box["status"], {"Ring": False})
    r = _run(box)
    assert "no capture-host/ change" in r.stdout
    assert "the deferral streak is over" in r.stdout
    assert _defer_state(box) is None
    assert str(box["called"]) and not box["called"].exists(), "…and nothing was restarted"


def test_a_HEALTHY_box_never_mentions_the_streak_at_all(box):
    """Silence is the correct output when there is nothing to say. A line on every tick would be the
    same noise the bar exists to avoid, one level down."""
    _advance(box)
    r = _run(box)
    assert "deferral streak" not in r.stdout and "NOT LOADED" not in r.stderr
    assert _defer_state(box) is None


def test_an_UNKNOWN_recording_state_counts_as_a_deferral_because_it_is_one(box):
    """The catch-all branch defers too, and it is the one that can persist for a whole night — the same
    reason the failure counter is keyed on the exit status rather than on `die`. Excluding it would omit
    exactly the longest-running kind."""
    _advance(box)
    box["status"].write_text("{ truncated")
    r = _run(box)
    assert "refusing to restart blind" in r.stderr
    assert _defer_state(box)[0] == 1


def test_a_CORRUPT_marker_reads_as_no_streak_and_never_stops_the_update(box):
    """An observability aid must never be the reason the box stops updating. Malformed content starts a
    fresh streak rather than aborting, matching the failure counter's own rule."""
    _advance(box)
    _write_status(box["status"], {"Ring": True})
    for junk in ("", "garbage\n", "notanumber 123\n", "3 notanepoch\n"):
        box["defers"].write_text(junk)
        r = _run(box)
        assert "deferred — a device is recording" in r.stdout, junk
        assert _defer_state(box) == (1, _defer_state(box)[1]), junk


def test_an_UNWRITABLE_marker_warns_but_the_deploy_still_proceeds(box, tmp_path):
    """Same degradation as the deployed-SHA marker: the aid fails, the deploy does not."""
    _advance(box)
    _write_status(box["status"], {"Ring": True})
    r = _run(box, TEPNA_DEFER_MARK=str(tmp_path / "no-such-dir" / "defers"))
    assert "could not record the deferral streak" in r.stderr
    assert "deferred — a device is recording" in r.stdout


# ── --pending-only: the PATIENT restart (§4, first box, owner-ordered 2026-09-07) ────────────────
# `--force-restart` covers the impatient operator. Nothing covered the box that merged at 23:50 and
# waited for the next 30-minute tick to re-ask a question whose answer changed the moment the last
# device stopped — median 8.27 h of running on-disk-but-not-loaded code. This mode runs the SAME step
# 5 and skips only the fetch, so it is cheap enough to put on a two-minute timer.


def test_pending_only_with_NOTHING_OWED_is_silent_and_costs_nothing(box):
    """🔴 The design's whole basis. At a two-minute cadence a line per tick is 720 journal lines a day
    in the unit whose legibility §4 is about — and it must not fetch, because 720 fetches a day is the
    other reason a fast timer would be unacceptable."""
    _advance(box)
    _run(box)  # normal tick: merges and restarts, marker now at HEAD
    r = _run(box, "--pending-only")
    assert r.returncode == 0
    assert r.stdout == "" and r.stderr == "", "a healthy box says nothing at all"


def test_pending_only_RESTARTS_a_debt_the_moment_the_box_goes_idle(box):
    """The night's shape: merge while recording (deferred), then the subject takes the sensor off. The
    patient tick must take it without waiting for the next half-hourly wake-up."""
    _advance(box)
    _write_status(box["status"], {"Ring": True})
    _run(box)
    assert "deferred — a device is recording" in _run(box).stdout
    assert not box["called"].exists(), "still recording, so nothing restarted"

    _write_status(box["status"], {"Ring": False})
    r = _run(box, "--pending-only")
    assert "box is idle — restarting the daemon" in r.stdout
    assert box["called"].read_text().strip() == "restart"
    assert box["mark"].read_text().strip() == _git(box["repo"], "rev-parse", "HEAD").stdout.strip()


def test_pending_only_still_DEFERS_while_the_box_is_recording(box):
    """It is the same interlock, not a second one — a fast timer must not become a way around it."""
    _advance(box)
    _write_status(box["status"], {"Ring": True})
    _run(box)
    r = _run(box, "--pending-only")
    assert "deferred — a device is recording" in r.stdout
    assert not box["called"].exists()


def test_pending_only_NEVER_FETCHES_so_it_cannot_deploy_new_code_by_itself(box):
    """It closes an OUTSTANDING debt; it does not open one. A commit that has not been pulled must stay
    unpulled — otherwise the two-minute timer becomes a two-minute deploy cadence, which is a different
    change than the one the owner ordered."""
    head_before = _git(box["repo"], "rev-parse", "HEAD").stdout.strip()
    _advance(box)  # new commit exists upstream, NOT yet on the box
    r = _run(box, "--pending-only")
    assert r.stdout == "" and r.stderr == ""
    assert _git(box["repo"], "rev-parse", "HEAD").stdout.strip() == head_before, "no fetch, no merge"
    assert not box["called"].exists()


def test_pending_only_with_an_ABSENT_marker_does_nothing_because_it_is_an_ACCELERATOR(box):
    """An absent marker leaves this mode with nothing to act on, and it exits silently.

    That reads like the fail-toward-restart rule being broken, and it is worth being explicit about why
    it is not. This mode never fetches, so `before` and `after` are the same local HEAD and cannot
    reveal a debt by themselves — the marker is the only witness. Its contract is an ACCELERATOR's: it
    closes debts the ordinary tick already RECORDED, it cannot discover one, and it is not the backstop.
    The half-hourly `auto` run still is, and it writes the marker on every restart and every deferral.
    A lost marker blinds that path identically (`running_sha` falls back to `$before` there too), so
    this adds no blind spot — it declines to invent a debt out of no information."""
    _advance(box)
    _write_status(box["status"], {"Ring": True})
    _run(box)
    assert box["mark"].exists(), "the deferral recorded the debt"
    box["mark"].unlink()
    r = _run(box, "--pending-only")
    assert r.stdout == "" and r.stderr == ""
    assert not box["called"].exists(), "and above all it did not restart a box it knows nothing about"
    # …while the ordinary tick, which fetches, remains the backstop and is not silent.
    assert "up to date" in _run(box).stdout


def _hand_commit(box):
    """New daemon code in the checkout that `main` upstream does not have."""
    (box["repo"] / "capture-host").mkdir(exist_ok=True)
    (box["repo"] / "capture-host" / "capture.py").write_text("by hand\n")
    _git(box["repo"], "add", "capture-host/capture.py")
    _git(box["repo"], "commit", "-qm", "by hand")


def test_pending_only_never_restarts_onto_ANOTHER_BRANCH(box, tmp_path):
    """🔴 The full run refuses this checkout, and two minutes later this tick restarted the daemon on it:
    the running process is a source of the debt since 2026-09-21, so this mode can discover one."""
    old = _git(box["repo"], "rev-parse", "HEAD").stdout.strip()
    _git(box["repo"], "checkout", "-qb", "hand")
    _hand_commit(box)
    r = _run(box, "--pending-only", TEPNA_VERSION_FETCH=_version(old))
    assert r.returncode == 0 and not box["called"].exists()
    assert r.stdout == "no restart from this tick — the checkout is on 'hand', not 'main'\n"
    # One line for each state, not one each 2 minutes.
    r = _run(box, "--pending-only", TEPNA_VERSION_FETCH=_version(old))
    assert r.stdout == "" and r.stderr == "" and not box["called"].exists()
    # A new state is a new line.
    _git(box["repo"], "checkout", "-qb", "other")
    assert "'other'" in _run(box, "--pending-only", TEPNA_VERSION_FETCH=_version(old)).stdout


def test_pending_only_never_restarts_onto_a_DIRTY_tree_and_takes_the_debt_when_it_is_clean(box, tmp_path):
    old = _git(box["repo"], "rev-parse", "HEAD").stdout.strip()
    _hand_commit(box)
    stray = box["repo"] / "stray.txt"
    stray.write_text("x")
    for want in ("no restart from this tick — the checkout has uncommitted changes\n", ""):
        r = _run(box, "--pending-only", TEPNA_VERSION_FETCH=_version(old))
        assert (r.returncode, r.stdout, r.stderr) == (0, want, "") and not box["called"].exists()
    stray.unlink()
    r = _run(box, "--pending-only", TEPNA_VERSION_FETCH=_version(old))
    assert "daemon restarted" in r.stdout and box["called"].exists()
    # The state ended, so the same state later is a new one.
    stray.write_text("x")
    assert "uncommitted" in _run(box, "--pending-only", TEPNA_VERSION_FETCH=_version(old)).stdout


def test_pending_only_holds_when_git_cannot_read_the_tree(box):
    old = _git(box["repo"], "rev-parse", "HEAD").stdout.strip()
    _hand_commit(box)
    (box["repo"] / ".git" / "index").write_bytes(b"not an index")
    r = _run(box, "--pending-only", TEPNA_VERSION_FETCH=_version(old))
    assert "git cannot read the state of the checkout" in r.stdout and not box["called"].exists()


def test_pending_only_with_an_UNWRITABLE_hold_mark_is_silent_and_still_holds(box, tmp_path):
    old = _git(box["repo"], "rev-parse", "HEAD").stdout.strip()
    _git(box["repo"], "checkout", "-qb", "hand")
    _hand_commit(box)
    _mkdir(tmp_path / "update-fails.pending-hold")
    r = _run(box, "--pending-only", TEPNA_VERSION_FETCH=_version(old))
    assert (r.returncode, r.stdout, r.stderr) == (0, "", "") and not box["called"].exists()


def test_pending_only_honours_the_content_gate_and_does_not_restart_for_docs(box):
    """Same gate, same reasoning: a restart drops every live BLE link, and at a two-minute cadence a
    gate that leaked would multiply that cost by the timer's frequency."""
    _advance(box)
    _write_status(box["status"], {"Ring": True})
    _run(box)
    head = _git(box["repo"], "rev-parse", "HEAD").stdout.strip()
    box["mark"].write_text(head + "\n")
    _advance(box, path="README")
    _git(box["repo"], "fetch", "-q", "origin", "main")
    _git(box["repo"], "merge", "-q", "--ff-only", "origin/main")
    _write_status(box["status"], {"Ring": False})
    r = _run(box, "--pending-only")
    assert "no capture-host/ change" in r.stdout
    assert not box["called"].exists(), "a docs-only delta must not restart, however often we look"


def test_an_unknown_mode_is_still_refused_and_the_usage_names_the_new_one(box):
    r = _run(box, "--nonsense")
    assert r.returncode != 0 and "--pending-only" in r.stderr


# ── one run at a time ─────────────────────────────────────────────────────────────────────────────


def test_a_SECOND_run_does_not_restart_the_daemon_a_second_time(box):
    """🔴 The reason the lock exists, and the reason it is taken BEFORE the marker is read. With the
    two-minute `--pending-only` timer alongside the hourly tick, two runs can overlap for the first
    time — and the restart decision is read-then-act on the marker. Both would read the OLD marker,
    both conclude a restart is owed, and both restart: the daemon's BLE links drop TWICE and bonding
    re-runs twice, for one debt."""
    _advance(box)
    _write_status(box["status"], {"Ring": True})
    _run(box)  # merged, deferred: the debt is recorded
    _write_status(box["status"], {"Ring": False})

    import fcntl

    box["lock"].touch()
    with open(box["lock"], "w") as held:  # stand in for the other run, holding the lock
        fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
        blocked = _run(box, "--pending-only")
        assert blocked.returncode == 0, "a lost race is not a failure"
        assert blocked.stdout == "" and blocked.stderr == "", "and the fast timer says nothing"
        assert not box["called"].exists(), "above all, it did not restart"
        hourly = _run(box)
        assert "holds the lock" in hourly.stdout, "an hourly tick DOES say why it did nothing"
        assert not box["called"].exists()

    # …and with the lock free, the same run restarts exactly once.
    r = _run(box, "--pending-only")
    assert "restarting the daemon" in r.stdout
    assert box["called"].read_text().strip() == "restart"


def test_an_UNWRITABLE_lock_path_degrades_OPEN_and_prints_nothing(box, tmp_path):
    """A box that cannot lock must still be able to finish a deploy — the failure this guards against
    costs a reconnect, not a night. And it must degrade SILENTLY: the shell reports a failed redirection
    on its own stderr, which is why the probe is wrapped in a subshell. Without that wrapper this path
    printed 'No such file or directory' on every single run, into the journal of the unit the lock
    exists to keep quiet."""
    _advance(box)
    r = _run(box, TEPNA_LOCK_FILE=str(tmp_path / "no-such-dir" / "update.lock"))
    assert r.returncode == 0
    assert "No such file" not in r.stdout and "No such file" not in r.stderr
    assert "restarting the daemon" in r.stdout, "the deploy still completes without a lock"


# ── a ring .dat pull is work in flight (OXYII-G1-TRANSACTIONAL-SYNC-FOLLOWUPS §1.2) ──────────────


def _write_status_oxy(path, lifecycle, *, recording=False):
    """A status.json whose ring publishes `oxy_lifecycle`, as the real daemon does."""
    d = {
        "updated": "now",
        "recording": recording,
        "devices": {
            "Wellue O2Ring-S": {"connected": True, "recording": recording, "oxy_lifecycle": lifecycle},
            "Polar H10": {"connected": True, "recording": recording},
        },
        "cpap": {"state": "idle"},
    }
    path.write_text(json.dumps(d))


def test_a_ring_PULL_in_flight_defers_the_restart(box):
    """🔴 The doff does two things at once — it ends the recording (so the box turns idle) AND it
    triggers the not-worn auto-pull. Neither pull state was a deferral condition, so the box read
    `idle` through a transactional sync and a restart could land mid-transfer. With the hourly timer
    that was roughly one tick in thirty; with tepna-update-pending.timer enabled it fires ~2 min after
    idle, squarely inside a pull that starts ~60-80 s after the doff settle."""
    _advance(box)
    for state in ("pulling", "paused_for_pull"):
        _write_status_oxy(box["status"], state)
        r = _run(box)
        assert "a ring .dat pull owns the link" in r.stdout, state
        assert not box["called"].exists(), f"{state} must not restart the daemon"
        assert box["mark"].exists(), "the debt is recorded so the next tick still sees it"


def test_the_pull_deferral_is_NOT_reported_as_a_CPAP_harvest(box):
    """Reusing the `harvesting` state would have been the one-line fix and would print a sentence that
    is false — the operator reading it would go looking at the CPAP."""
    _advance(box)
    _write_status_oxy(box["status"], "pulling")
    out = _run(box).stdout
    assert "CPAP harvest" not in out
    assert "ring .dat pull" in out


def test_a_pull_deferral_is_not_a_FAILURE(box):
    """Same contract as `harvesting`: deferring is this script working, so it must not set drifted and
    must not land the unit in systemctl --failed on a box nobody logs into."""
    _advance(box)
    _write_status_oxy(box["status"], "pulling")
    assert _run(box).returncode == 0


def test_an_ordinary_lifecycle_does_NOT_defer(box):
    """`live`, `connected`, `idle_unworn` and friends are not pulls. A guard that blocked on any
    lifecycle value would refuse every restart forever."""
    _advance(box)
    for state in ("live", "connected", "idle_unworn", "disconnected", "not_seen", "recovering"):
        _write_status_oxy(box["status"], state)
        r = _run(box)
        assert "box is idle — restarting" in r.stdout, state
        box["called"].unlink(missing_ok=True)
        box["mark"].unlink(missing_ok=True)
        _advance(box)


def test_a_device_WITHOUT_oxy_lifecycle_reads_idle_not_unknown(box):
    """⚠️ The opposite of the `cpap.state` rule, deliberately. `oxy_lifecycle` is a RING field — the
    Polars and the Coospo never publish it — so requiring presence would make every non-ring device
    read `unknown` and refuse restarts forever on a box with no O2Ring."""
    _advance(box)
    _write_status(box["status"], {"Polar H10": False, "Polar Sense": False})
    r = _run(box)
    assert "box is idle — restarting the daemon" in r.stdout
    assert "unknown" not in r.stdout and "unknown" not in r.stderr


def test_RECORDING_still_outranks_a_pull_state(box):
    """Both can be true during a handoff. `recording` is the older and better-evidenced guard and its
    message is the one an operator needs, so it must win rather than being shadowed."""
    _advance(box)
    _write_status_oxy(box["status"], "pulling", recording=True)
    assert "a device is recording" in _run(box).stdout


# ── what the daemon is ON comes from the daemon, not from the deploy marker ────────────────────────
# Residue 2026-09-05-content-gate-diffs-from-a-stale-marker and 2026-09-06-update-log-prints-marker-
# as-daemon. The marker records what the UPDATER last deployed; a restart by anyone else leaves it
# behind, and the content gate then diffs code the daemon already has and fires a redundant,
# content-justified restart at the first doff of the night.
def _hand_restarted_box(box):
    """Deploy HEAD1 through the updater (marker = HEAD1), then land HEAD2 with a capture.py change and
    fast-forward the checkout BY HAND — the shape of an operator restart the updater never saw. The
    marker still says HEAD1; the truth is HEAD2."""
    _advance(box)
    _write_status(box["status"], {"Ring": False})
    _run(box)
    head1 = _git(box["repo"], "rev-parse", "HEAD").stdout.strip()
    assert box["mark"].read_text().strip() == head1
    box["called"].unlink()
    _advance(box)  # capture-host code moved upstream
    _git(box["repo"], "fetch", "-q", "origin", "main")
    _git(box["repo"], "merge", "-q", "--ff-only", "origin/main")
    head2 = _git(box["repo"], "rev-parse", "HEAD").stdout.strip()
    assert head1 != head2 and box["mark"].read_text().strip() == head1
    return head1, head2


def _version(sha):
    return 'echo \'{"git": "%s", "dirty": false, "started": 1.0}\'' % sha


def test_a_daemon_already_on_HEAD_is_not_restarted_because_the_marker_is_stale(box):
    """THE PLANT. Marker HEAD1, daemon HEAD2 (hand-restarted), disk HEAD2. The old gate diffed
    HEAD1..HEAD2 -- capture-host/, found the change the daemon already runs, and restarted into
    identical code — at the first moment recording went false."""
    head1, head2 = _hand_restarted_box(box)
    r = _run(box, TEPNA_VERSION_FETCH=_version(head2))
    assert r.returncode == 0, r.stderr
    assert not box["called"].exists(), "restarted into code the daemon was already running"
    assert "restart still OWED" not in r.stdout
    assert "using the deploy marker" not in r.stdout


def test_the_same_box_with_the_daemon_silent_falls_back_to_the_marker_AND_SAYS_SO(box):
    """The fallback is the old behaviour — one redundant restart — and the difference is that it is now
    labelled: a daemon that stops answering is never mistaken for one that agreed."""
    head1, head2 = _hand_restarted_box(box)
    r = _run(box, TEPNA_VERSION_FETCH="false")
    assert r.returncode == 0, r.stderr
    assert "daemon not answering" in r.stdout and "using the deploy marker " + head1[:12] in r.stdout
    assert "stale after any restart it did not perform" in r.stdout
    assert "the deploy marker says " + head1[:12] in r.stdout  # never "the daemon is on"
    assert "the daemon is on" not in r.stdout
    assert box["called"].exists()


def test_a_daemon_reporting_an_ABBREVIATED_sha_is_on_HEAD_not_behind_it(box):
    """THE PLANT, and the reason the test above it passed while the box failed for weeks.

    That test feeds `_version(head2)` — a FULL 40-character sha. Production never does: `/api/version`
    reports `build_id.probe`'s `git rev-parse --short HEAD`, whose length is git's choice, measured 12
    characters on 2026-09-19 and 8 on 2026-09-23 on the same box. Against a full `$after` the string
    compare is true for every commit that exists, so `restart_owed` could never reach 0 by that branch.

    Measured live on vigil 2026-09-23 with the daemon running exactly the disk code:
    `restart still OWED from an earlier tick — the daemon is on beee0537, disk is at beee05377fc3`,
    against `rev-parse HEAD` = `beee05377fc39a9b2971838de6e5bf0363adbb31`. 544 such lines on 09-22, 104 of
    them naming a prefix of the disk sha.

    It does NOT cause a needless restart, and this test asserts that too (`box["called"]`): the content
    gate diffs `running_sha..after -- capture-host/`, git resolves the abbreviation there, and a
    same-commit range is empty. The outcome was right — produced by a RESCUE rather than by the
    comparison being right, which is what makes it worth fixing at the comparison.

    Parameterised over both observed lengths AND git's own answer, so the test cannot pass by agreeing
    with one abbreviation length that happens to be current."""
    head1, head2 = _hand_restarted_box(box)
    import subprocess as _sp

    gits = _sp.run(
        ["git", "-C", str(box["repo"]), "rev-parse", "--short", "HEAD"], capture_output=True, text=True
    ).stdout.strip()
    for abbrev in (head2[:8], head2[:12], gits):
        assert abbrev and head2.startswith(abbrev), f"bad fixture abbreviation {abbrev!r}"
        box["called"].unlink(missing_ok=True)
        r = _run(box, TEPNA_VERSION_FETCH=_version(abbrev))
        assert r.returncode == 0, r.stderr
        assert "restart still OWED" not in r.stdout, (
            f"an abbreviated sha ({abbrev}, {len(abbrev)} chars) is the SAME commit as {head2[:12]}, "
            f"not an older one: {r.stdout}"
        )
        assert not box["called"].exists(), "restarted into code the daemon was already running"


def test_an_abbreviation_the_checkout_CANNOT_name_still_reads_as_owed(box):
    """The control against over-resolving. A daemon reporting a sha this checkout does not have is exactly
    the case a restart is for, so the resolve must FAIL CLOSED and leave the debt standing. `--verify
    --quiet` with `^{commit}` also rejects an ambiguous prefix, and an ambiguous prefix is not evidence of
    agreement."""
    head1, head2 = _hand_restarted_box(box)
    r = _run(box, TEPNA_VERSION_FETCH=_version("dead0beef"))
    assert r.returncode == 0, r.stderr
    assert "restart still OWED" in r.stdout, r.stdout
    assert box["called"].exists(), "a sha the checkout cannot name must not be read as agreement"


def test_a_daemon_reporting_an_OLDER_sha_is_the_owed_case_and_is_labelled_as_the_daemon(box):
    """Disk HEAD2, daemon genuinely on HEAD1: restart owed, and the line says where the number came
    from."""
    head1, head2 = _hand_restarted_box(box)
    r = _run(box, TEPNA_VERSION_FETCH=_version(head1))
    assert "restart still OWED" in r.stdout and "the daemon is on " + head1[:12] in r.stdout
    assert box["called"].exists()


@pytest.mark.parametrize(
    "fetch",
    [
        'echo \'{"git": "unknown"}\'',  # a tarball deploy: build_id could not tell
        "echo 'not json'",
        "echo '{\"git\": 7}'",
        "echo ''",
    ],
)
def test_an_unusable_version_report_is_absence_never_a_sha(box, fetch):
    """§∅: an answer the updater cannot use is treated exactly like no answer — the marker path, with
    its label — never as a sha to diff from."""
    head1, head2 = _hand_restarted_box(box)
    r = _run(box, TEPNA_VERSION_FETCH=fetch)
    assert "using the deploy marker " + head1[:12] in r.stdout
    assert "the deploy marker says" in r.stdout


def test_the_docs_only_advance_names_the_source_and_never_claims_identity(box):
    """After a docs-only deploy the marker advances to HEAD while the process keeps its start sha. The
    line used to read as if the daemon were ON the new sha; it now says whose number it is."""
    _advance(box)
    _write_status(box["status"], {"Ring": False})
    _run(box)
    head1 = _git(box["repo"], "rev-parse", "HEAD").stdout.strip()
    box["called"].unlink()
    _advance(box, path="README")
    r = _run(box, TEPNA_VERSION_FETCH=_version(head1))
    assert "capture-host CODE is current (the daemon is on " + head1[:12] in r.stdout
    assert "marker advanced to" in r.stdout
    assert not box["called"].exists()


def _docs_only_deploy(box):
    """A box whose daemon runs HEAD1 while the checkout moved to a docs-only HEAD2. Returns both."""
    _advance(box)
    _write_status(box["status"], {"Ring": False})
    _run(box)
    head1 = _git(box["repo"], "rev-parse", "HEAD").stdout.strip()
    box["called"].unlink()
    _advance(box, path="README")
    r = _run(box, TEPNA_VERSION_FETCH=_version(head1))
    assert "marker advanced to" in r.stdout, r.stdout
    return head1, _git(box["repo"], "rev-parse", "HEAD").stdout.strip()


def test_a_docs_only_advance_is_reported_ONCE_and_every_later_tick_is_silent(box):
    """The process keeps its start sha after a docs-only deploy, so its sha differs from HEAD until the
    next restart. Each two-minute tick called that a debt and cancelled it one line later: 2506 of 3112
    OWED lines on vigil from 2026-11-17 to 2026-11-24. The line must hold no debt it does not owe."""
    head1, head2 = _docs_only_deploy(box)
    for _ in range(2):
        r = _run(box, "--pending-only", TEPNA_VERSION_FETCH=_version(head1))
        assert r.returncode == 0 and r.stdout == "" and r.stderr == "", (r.stdout, r.stderr)
    r = _run(box, TEPNA_VERSION_FETCH=_version(head1))
    assert "nothing to do" in r.stdout and "OWED" not in r.stdout and "marker advanced" not in r.stdout
    assert box["mark"].read_text().strip() == head2
    assert not box["called"].exists()


def test_code_on_top_of_a_docs_only_advance_is_still_announced_and_restarts(box):
    """The control against silence that swallows a debt: the marker reads HEAD2, the daemon runs HEAD1,
    and code lands on top."""
    head1, _ = _docs_only_deploy(box)
    _advance(box)
    _write_status(box["status"], {"Ring": True})
    r = _run(box, TEPNA_VERSION_FETCH=_version(head1))
    assert "OWED" not in r.stdout, "this tick merged it, so no earlier tick owes it"
    assert not box["called"].exists()
    _write_status(box["status"], {"Ring": False})
    r = _run(box, "--pending-only", TEPNA_VERSION_FETCH=_version(head1))
    assert "restart still OWED" in r.stdout and "the daemon is on " + head1[:12] in r.stdout
    assert box["called"].exists()


def test_an_unnameable_daemon_sha_reports_the_debt_before_the_reason(box):
    """A failed diff restores the restart, and both lines stand: the debt, then why nothing cancels it."""
    _hand_restarted_box(box)
    r = _run(box, TEPNA_VERSION_FETCH=_version("dead0beef"))
    assert r.stdout.index("restart still OWED") < r.stdout.index("cannot establish what changed")
    assert box["called"].exists()


def test_a_forced_restart_still_names_the_outstanding_debt(box):
    """`--force-restart` skips the content gate, so no gate verdict stands between it and the line."""
    head1, _ = _docs_only_deploy(box)
    r = _run(box, "--force-restart", TEPNA_VERSION_FETCH=_version(head1))
    assert "restart still OWED" in r.stdout and "cannot establish" not in r.stdout
    assert box["called"].exists()


def test_a_docs_only_advance_from_the_marker_names_the_fallback_once(box):
    """With a silent daemon the marker is the authority. The advance says so, and then owes nothing."""
    _advance(box)
    _write_status(box["status"], {"Ring": False})
    _run(box)
    box["called"].unlink()
    _advance(box, path="README")
    r = _run(box)
    assert r.stdout.count("using the deploy marker") == 1 and "marker advanced to" in r.stdout
    assert _run(box, "--pending-only").stdout == ""
    assert not box["called"].exists()


# ---------------------------------------------------------------- steps 3 + 4 run for a 0644 script


def _upstream_deploy_script(box, name, body, mode=0o644):
    """Put a stub deploy/<name> UPSTREAM at the given MODE, acquired by the checkout on fast-forward.
    0644 is the real committed mode of sync-apps.sh and check-system-files.sh (`git ls-files -s`)."""
    d = box["up"] / "capture-host" / "deploy"
    d.mkdir(parents=True, exist_ok=True)
    p = d / name
    p.write_text(body)
    p.chmod(mode)
    _git(box["up"], "add", "-A")
    _git(box["up"], "commit", "-qm", f"deploy script {name}")


def test_the_served_bundles_are_synced_even_though_sync_apps_is_committed_0644(box, tmp_path):
    """THE OTHER HALF OF THE EXEC-BIT LESSON. `test_a_unit_that_directly_execs_a_repo_script_requires_
    the_exec_bit` covers execve; this covers a script the updater runs THROUGH `bash`, where the mode is
    irrelevant to execution and an `-x` guard is therefore a silent skip. sync-apps.sh has been committed
    0644 since it was written, so step 3 — "a git pull is only HALF a deploy" — never ran from the timer:
    measured 2026-09-21 on vigil, 29 of 34 served bundles stale while every tick logged the fast-forward
    and the daemon restarted. The plant is the real mode, 0644; the fixture used by the other tests
    chmods its stub to 0755, which is why 40 green tests never saw it."""
    marker = tmp_path / "synced"
    _upstream_deploy_script(box, "sync-apps.sh", f'#!/usr/bin/env bash\necho ran > "{marker}"\n')
    _advance(box)
    r = _run(box)
    assert marker.exists(), f"sync-apps.sh was not run after the fast-forward (mode 0644)\n{r.stderr}"
    # the checkout acquired it at 0644 — the plant is the real shape, not a test convenience
    mode = subprocess.run(
        ["git", "-C", str(box["repo"]), "ls-files", "-s", "capture-host/deploy/sync-apps.sh"],
        capture_output=True,
        text=True,
    ).stdout.split()[0]
    assert mode == "100644", mode


def test_system_file_drift_is_reported_even_though_the_checker_is_committed_0644(box):
    """Step 4, same guard, same defect: a 0644 check-system-files.sh was skipped every tick, so /etc drift
    was never reported by the timer at all (the other drift tests chmod their stub to 0755)."""
    _upstream_deploy_script(box, "check-system-files.sh", '#!/usr/bin/env bash\necho "tepna-clock.sh STALE"\nexit 1\n')
    r = _run(box)
    assert r.returncode == 1 and "a HUMAN must run" in r.stderr, r.stderr


# ---------------------------------------------------------------- step 3 is keyed on the SERVED TREE


def _upstream_sync_stub(box, marker, check_exit):
    """A sync-apps.sh whose `--check` reports the served tree's state and whose bare run records a sync."""
    _upstream_deploy_script(
        box,
        "sync-apps.sh",
        f'#!/usr/bin/env bash\nif [ "${{1:-}}" = "--check" ]; then exit {check_exit}; fi\necho ran > "{marker}"\n',
    )


def test_a_stale_served_tree_is_synced_even_when_THIS_tick_moved_nothing(box, tmp_path):
    """Two units fast-forward the checkout (this one and tepna-sync-main). Measured 2026-09-21 10:01/10:02
    on vigil: sync-main moved the ref one minute before the hourly tick, the tick read "up to date —
    nothing to do", and 30 of 35 served bundles stayed stale under an already-fixed guard, because the
    serve step lived inside the "this run moved the ref" branch. The step is keyed on the served tree's
    STATE now: `--check` says stale ⇒ sync, on every tick."""
    marker = tmp_path / "synced"
    _upstream_sync_stub(box, marker, check_exit=1)
    _run(box)  # acquire the stub (this run moves the ref)
    marker.unlink()
    r = _run(box)  # up to date — nothing to fast-forward
    assert "nothing to do" in r.stderr or "nothing to do" in r.stdout, r.stderr
    assert marker.exists(), f"served tree stale, ref unmoved, and step 3 did not sync\n{r.stderr}"


def test_a_current_served_tree_is_not_re_synced(box, tmp_path):
    """`--check` clean ⇒ no copy: the step is a state check, not an hourly rewrite of /srv/tepna/app."""
    marker = tmp_path / "synced"
    _upstream_sync_stub(box, marker, check_exit=0)
    _run(box)
    assert not marker.exists()
    _advance(box)
    _run(box)  # even a fast-forward does not sync a tree that already matches
    assert not marker.exists()


def test_a_HELD_BLE_LINK_DEFERS_THE_RESTART_and_says_so(box):
    """🔴 MEASURED DEFECT, vigil 2026-10-11. At 12:00:45 hci2 held 2 LE central links (one AUTH ENCRYPT)
    while the daemon reported idle; at 12:01:06 this updater logged "box is idle — restarting the
    daemon" and restarted it; at 12:01:45 one link remained and the daemon had a new pid. A restart
    drops every link, so a wearer's night is split into two file-sets across that seam — the loss the
    night-is-the-recording work exists to stitch, newly manufactured by the updater.

    `recording_state` cannot see this: it asks the DAEMON whether a device is recording, and a link can
    be up before a stream starts, through a reconnect, or for a shadow poll. So the interlock reads the
    KERNEL (sysfs `hciN:HANDLE` entries) — it must not depend on the stack it is protecting."""
    _advance(box)
    (box["ble"] / "hci2").mkdir()  # the radio itself is not a link
    (box["ble"] / "hci2:3585").mkdir()  # ...these two are
    (box["ble"] / "hci2:3586").mkdir()
    r = _run(box)
    assert r.returncode == 0, r.stderr
    out = r.stdout + r.stderr
    assert "restarting the daemon" not in out, "a held BLE link must not be read as an idle box:\n" + out
    assert not box["called"].exists(), "the restart helper must not have been invoked"
    # NAMED, not a bare "not idle" — the log is the only witness on a box nobody logs into
    assert "links:2" in out, out
    assert "a held BLE link is not an idle box" in out, out


def test_the_RADIO_alone_is_not_a_LINK_so_an_empty_radio_still_restarts(box):
    """The control that makes the test above mean something. `hci2` is the radio; only `hci2:HANDLE` is
    a connection. If the counter matched the radio directory the interlock would defer forever on any
    box that HAS Bluetooth, which is every box — a permanent refusal reading as caution."""
    _advance(box)
    (box["ble"] / "hci0").mkdir()
    (box["ble"] / "hci2").mkdir()
    r = _run(box)
    assert r.returncode == 0, r.stderr
    assert "box is idle — restarting the daemon" in (r.stdout + r.stderr), r.stdout + r.stderr
    assert box["called"].exists(), "two radios with no connections is an idle box"


def test_a_link_that_JUST_DROPPED_still_defers_for_the_quiet_window(box):
    """An instantaneous read would let a reconnect between two samples look like an idle radio for the
    one second the updater happened to look. The mark file carries when links were last SEEN, so the
    window is measured from that rather than from this invocation."""
    _advance(box)
    box["ble_seen"].write_text(str(int(time.time()) - 5))  # links seen 5 s ago, none now
    r = _run(box)
    assert "restarting the daemon" not in (r.stdout + r.stderr), r.stdout
    assert "within 180s of the last link" in (r.stdout + r.stderr), r.stdout
    # ...and once the window has passed, the same empty radio restarts. A SECOND `_advance` is needed
    # because the deferred run still fast-forwarded the checkout: only the restart was withheld, so
    # without new pending code the next invocation correctly reports "nothing to do" — which would make
    # this assertion pass or fail for the wrong reason.
    _advance(box, "capture-host/writers.py")
    box["ble_seen"].write_text(str(int(time.time()) - 600))
    r2 = _run(box)
    assert "box is idle — restarting the daemon" in (r2.stdout + r2.stderr), r2.stdout
    assert box["called"].exists(), "an empty radio past the quiet window is an idle box"


def _write_status_devs(path, devs):
    """status.json with whole per-device dicts, so a test can set `charging` and `connected`."""
    path.write_text(json.dumps({"updated": "now", "recording": False, "devices": devs}))


def test_links_held_ONLY_by_devices_on_their_CHARGER_do_not_hold_the_restart(box):
    """🔴 MEASURED DEFECT, vigil 2026-10-17: 194 deferrals over 6h32m (`links:1`) while no device was
    recording. The O2Ring and the Verity hold their link on the charger all day, so the box never read
    idle. A device the daemon reports as connected, on its charger and not recording excuses one link."""
    _advance(box)
    _write_status_devs(
        box["status"],
        {
            "Ring": {"connected": True, "charging": True, "recording": False},
            "Sense": {"connected": True, "charging": True, "recording": False},
        },
    )
    (box["ble"] / "hci2").mkdir()
    (box["ble"] / "hci2:3220").mkdir()
    (box["ble"] / "hci2:3621").mkdir()
    r = _run(box)
    out = r.stdout + r.stderr
    assert r.returncode == 0, r.stderr
    assert "box is idle — restarting the daemon" in out, out
    assert box["called"].exists(), "two charging devices holding two links is an idle box"
    assert "each held by a device on its charger" in out, out
    assert not box["ble_seen"].exists(), "an excused link must not arm the quiet window"


def test_a_link_BEYOND_the_charging_devices_still_defers(box):
    """The excuse is a count, never a blanket: a third link (a worn strap, the CPAP stream) holds."""
    _advance(box)
    _write_status_devs(
        box["status"],
        {
            "Ring": {"connected": True, "charging": True, "recording": False},
            "Sense": {"connected": True, "charging": True, "recording": False},
        },
    )
    for h in ("hci2:1", "hci2:2", "hci2:3"):
        (box["ble"] / h).mkdir()
    r = _run(box)
    out = r.stdout + r.stderr
    assert "restarting the daemon" not in out, out
    assert not box["called"].exists()
    assert "links:3, of which 2 held by a device on its charger" in out, out


def test_charging_NULL_is_no_claim_and_excuses_nothing(box):
    """§∅ — the daemon publishes `charging: null` when it cannot tell. Only an exact `true` excuses."""
    for v in (None, False, "yes", 1):
        _advance(box)  # a deferred run still fast-forwards, so each case needs new pending code
        _write_status_devs(box["status"], {"Ring": {"connected": True, "charging": v, "recording": False}})
        (box["ble"] / "hci2:7").mkdir(exist_ok=True)
        r = _run(box)
        out = r.stdout + r.stderr
        assert "restarting the daemon" not in out, (v, out)
        assert "links:1" in out, (v, out)
    assert not box["called"].exists()


def test_a_charging_device_that_is_NOT_connected_excuses_nothing(box):
    """A device on the charger with no link of its own cannot account for the link that is there."""
    _advance(box)
    _write_status_devs(box["status"], {"Ring": {"connected": False, "charging": True, "recording": False}})
    (box["ble"] / "hci2:7").mkdir()
    r = _run(box)
    out = r.stdout + r.stderr
    assert "restarting the daemon" not in out, out
    assert "links:1" in out, out
    assert not box["called"].exists()


def test_an_UNREADABLE_sysfs_defers_rather_than_reading_as_no_links(box):
    """§∅ — the absence of evidence about the links is not evidence that there are none, and the costs
    are asymmetric: deferring loses one timer tick, restarting over a live link splits a night. So an
    unreadable sysfs is `unknown` and defers, exactly as an unreadable status.json does."""
    _advance(box)
    r = _run(box, TEPNA_BLE_SYSFS=str(box["ble"] / "does-not-exist"))
    assert "restarting the daemon" not in (r.stdout + r.stderr), r.stdout
    assert "cannot read" in (r.stdout + r.stderr), r.stdout
    assert not box["called"].exists()


# ── THE FOLD INTERLOCK ───────────────────────────────────────────────────────────────────────────
# A pull moves the fold's compute closure, and `trio-batch.mjs` re-reads its `CODE_DIGEST` per night.
# So a tick that lands new code under a running fold voids every night that run already stamped. On
# 2026-12-02 that cost 54 of 58 planned nights. `deploy/tepna-fold.sh` publishes the run as a PID
# marker, and these cases pin the hold, its end, and every shape that must still deploy.
@contextlib.contextmanager
def _folding(box, *, alive=True, named=True, age=0.0):
    """Hold a run marker the way the wrapper writes it: one PID, and no trap to remove it.

    `named` decides whether the live process's own `/proc` cmdline names `trio-batch`, which is what
    separates the real fold from a reused PID."""
    root = box["repo"].parent
    mark = root / "fold-running"
    stem = "trio-batch.mjs" if named else "other-work.sh"
    script = root / stem
    script.write_text("sleep 60\n")
    proc = subprocess.Popen(["bash", str(script)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    pid = proc.pid
    if not alive:
        proc.terminate()
        proc.wait(timeout=10)
    mark.write_text(f"{pid}\n")
    if age:
        t = time.time() - age
        os.utime(mark, (t, t))
    try:
        yield mark
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()


def test_a_pull_is_HELD_while_a_fold_runs(box):
    _advance(box)
    was = _head(box)
    with _folding(box) as mark:
        r = _run(box, TEPNA_FOLD_RUN_MARK=str(mark))
    assert r.returncode == 0, r.stderr
    assert "held" in r.stdout and "voids every night" in r.stdout, r.stdout
    assert _head(box) == was, "moved the checkout under a running fold"
    assert not box["called"].exists(), "restarted the daemon on a tick that deployed nothing"


def test_the_hold_ENDS_once_the_fold_s_process_is_gone(box):
    """Nothing removes the marker, because the wrapper `exec`s the fold. So a dead PID is the normal
    end of a hold, not an error."""
    _advance(box)
    was = _head(box)
    with _folding(box, alive=False) as mark:
        r = _run(box, TEPNA_FOLD_RUN_MARK=str(mark))
    assert r.returncode == 0, r.stderr
    assert "updated" in r.stdout and "held" not in r.stdout, r.stdout
    assert _head(box) != was, "held the pull behind a marker whose process had exited"


def test_a_marker_older_than_the_bound_holds_nothing(box):
    """A PID can be reused, and the marker outlives its run. The fold's cap is 9900 s, so a marker
    this old names no live fold whatever is running under that number now."""
    _advance(box)
    was = _head(box)
    with _folding(box, age=4 * 3600) as mark:
        r = _run(box, TEPNA_FOLD_RUN_MARK=str(mark))
    assert "updated" in r.stdout and "held" not in r.stdout, r.stdout
    assert _head(box) != was


def test_a_live_PID_running_something_else_holds_nothing(box):
    """The second half of the reuse guard: the process must still name the fold's own tool."""
    _advance(box)
    was = _head(box)
    with _folding(box, named=False) as mark:
        r = _run(box, TEPNA_FOLD_RUN_MARK=str(mark))
    assert "updated" in r.stdout and "held" not in r.stdout, r.stdout
    assert _head(box) != was


@pytest.mark.parametrize(
    "body, why",
    [("", "an empty marker"), ("not-a-pid\n", "a marker that carries no number"), ("-1\n", "a negative PID")],
)
def test_a_marker_that_names_no_PID_holds_nothing(box, tmp_path, body, why):
    _advance(box)
    mark = tmp_path / "fold-running"
    mark.write_text(body)
    r = _run(box, TEPNA_FOLD_RUN_MARK=str(mark))
    assert "updated" in r.stdout, f"{why} held the pull: {r.stdout}"


def test_an_ABSENT_marker_deploys(box):
    """A box that never folds must still deploy. No marker is no fold."""
    _advance(box)
    r = _run(box, TEPNA_FOLD_RUN_MARK=str(box["repo"].parent / "no-such-marker"))
    assert r.returncode == 0 and "updated" in r.stdout, r.stdout


def test_a_tick_with_nothing_to_pull_says_nothing_about_the_fold(box):
    """The question is whether this tick WOULD move the checkout. A quiet box moves nothing, so the
    fold never enters its verdict."""
    with _folding(box) as mark:
        r = _run(box, TEPNA_FOLD_RUN_MARK=str(mark))
    assert r.returncode == 0 and "nothing to do" in r.stdout
    assert "held" not in r.stdout, r.stdout


def test_a_held_pull_records_no_deferral_streak(box):
    """The deferral streak counts code that sits on disk unloaded. A held pull puts none there, so it
    must not raise that debt or its warning."""
    _advance(box)
    with _folding(box) as mark:
        r = _run(box, TEPNA_FOLD_RUN_MARK=str(mark))
    assert r.returncode == 0, r.stderr
    assert not box["defers"].exists(), "counted a held pull as a restart debt"


# ---------------------------------------------------------------- git's clean-up of its own store


def _loose(box):
    return int(_git(box["repo"], "count-objects").stdout.split()[0])


def _in_folder_17(k):
    """`k` file texts whose blob lands in `objects/17`: the one folder that git samples to see if work is due."""
    out, i = [], 0
    while len(out) < k:
        text = f"{i}\n"
        if hashlib.sha1(f"blob {len(text)}\0{text}".encode()).hexdigest().startswith("17"):
            out.append(text)
        i += 1
    return out


def _due(box):
    """A store that `gc --auto` wants to clean, with each loose object still in use."""
    for i, text in enumerate(_in_folder_17(6)):
        (box["up"] / f"f{i}").write_text(text)
        _git(box["up"], "add", f"f{i}")
    _git(box["up"], "commit", "-qm", "many files")
    _git(box["repo"], "config", "gc.auto", "1")
    _git(box["repo"], "config", "maintenance.auto", "false")
    _git(box["repo"], "pull", "-q", "--ff-only")
    _git(box["repo"], "config", "--unset", "maintenance.auto")
    assert _loose(box) >= 6


def _gc_mark(box):
    return box["fails"].with_name(box["fails"].name + ".gc-failed")


def test_the_update_cleans_the_git_store_BEFORE_it_ends(box):
    """🔴 git started this as a detached process, and systemd killed it with the unit: 12,009 loose objects
    stayed 12,009 after two runs. So the objects must be packed when the script has returned."""
    _due(box)
    r = _run(box)
    assert r.returncode == 0 and "git cleaned its store — loose before: " in r.stdout
    assert _loose(box) == 0
    # Nothing left to do: no line on an ordinary tick.
    assert "cleaned" not in _run(box).stdout


def test_the_clean_up_DELETES_no_object_that_nothing_refers_to(box):
    """Work that somebody dropped on the box can live only there. Three weeks old is past git's own limit."""
    _due(box)
    lost = _git(box["repo"], "hash-object", "-w", str(box["status"])).stdout.strip()
    old = time.time() - 21 * 86400
    os.utime(box["repo"] / ".git" / "objects" / lost[:2] / lost[2:], (old, old))
    r = _run(box)
    assert "cleaned" in r.stdout
    assert _git(box["repo"], "cat-file", "-e", lost).returncode == 0
    # One such object is below git's limit, so it is no reason to wait a week.
    assert "stay loose" not in r.stderr and not _gc_mark(box).exists()


def _orphans(box, k):
    """`k` loose objects that nothing refers to, in the folder that git samples."""
    for text in _in_folder_17(k):
        subprocess.run(
            ["git", "-C", str(box["repo"]), "hash-object", "-w", "--stdin"], input=text, text=True, check=True
        )


@pytest.mark.parametrize(
    "auto,k,waits", [("1", 2, True), ("256", 2, True), ("257", 2, False), (None, 27, False), (None, 28, True)]
)
def test_a_store_of_objects_that_NOTHING_refers_to_waits_a_week_and_says_so_once(box, auto, k, waits):
    """`--no-prune` keeps them, so git wants the same clean-up at each hourly run, with no end. The limit is
    git's own: `gc.auto` / 256, rounded up, and 6700 when nobody set it."""
    if auto:
        _git(box["repo"], "config", "gc.auto", auto)
    _orphans(box, k)
    before = _loose(box)
    r = _run(box)
    assert r.returncode == 0 and before >= k and not box["fails"].exists()
    assert _gc_mark(box).exists() == waits
    assert ("stay loose, because nothing refers to them" in r.stderr) == waits
    if waits:
        assert f"{_loose(box)} objects" in r.stderr and "The next clean-up is in 168h" in r.stderr
    assert _loose(box) >= k
    assert "stay loose" not in _run(box).stderr


def test_a_store_with_the_clean_up_turned_OFF_is_never_over_the_limit(box):
    _git(box["repo"], "config", "gc.auto", "0")
    _orphans(box, 3)
    assert "stay loose" not in _run(box).stderr and not _gc_mark(box).exists()


def test_neither_the_fetch_nor_the_merge_starts_a_DETACHED_clean_up(box, tmp_path):
    """Read from git's own trace of its children, for a run that really moves the checkout."""
    _due(box)
    _advance(box)
    trace = tmp_path / "trace"
    r = _run(box, GIT_TRACE=str(trace))
    assert "updated" in r.stdout
    seen = trace.read_text()
    assert "fetch" in seen and "merge" in seen
    assert "maintenance run" not in seen and "gc --auto" not in seen


@pytest.mark.parametrize("why", ["recording", "unknown", "link", "pending", "no-restart", "restart", "held", "waiting"])
def test_the_clean_up_waits_for_an_idle_box_and_a_full_run(box, tmp_path, why):
    _due(box)
    mode, env, before = [], {}, _loose(box)
    if why == "recording":
        _write_status(box["status"], {"Ring": True})
    elif why == "unknown":
        box["status"].unlink()
    elif why == "link":
        (box["ble"] / "hci0:1").write_text("")
    elif why in ("pending", "no-restart"):
        mode = [f"--{why}" + ("-only" if why == "pending" else "")]
    elif why == "restart":
        _advance(box)
    elif why == "waiting":
        _gc_mark(box).write_text(f"{int(time.time()) - 3600}\n")
    if why == "held":
        _advance(box, path="README")
        with _folding(box) as mark:
            r = _run(box, TEPNA_FOLD_RUN_MARK=str(mark))
        assert "a fold is running" in r.stdout
    else:
        r = _run(box, *mode, **env)
    assert "cleaned" not in r.stdout and _loose(box) >= before
    assert box["called"].exists() == (why == "restart")


def test_a_clean_up_that_hits_its_LIMIT_warns_once_and_is_not_a_failed_run(box):
    """A stopped clean-up leaves a half-written pack, so a try each hour would fill the disk."""
    _due(box)
    r = _run(box, TEPNA_GC_LIMIT_S="0.001")
    assert r.returncode == 0 and "exit 124" in r.stderr and "the next try is in 168h" in r.stderr
    assert not box["fails"].exists() and _loose(box) > 0
    r = _run(box)
    assert "clean-up" not in r.stderr and _loose(box) > 0
    # The wait ends, and a clean-up that works removes the mark.
    _gc_mark(box).write_text(f"{int(time.time()) - 8 * 86400}\n")
    assert "cleaned" in _run(box).stdout and not _gc_mark(box).exists()


@pytest.mark.parametrize("stamp", ["garbage", "99999999999"])
def test_a_MALFORMED_or_FUTURE_clean_up_mark_does_not_hold_it(box, stamp):
    _due(box)
    _gc_mark(box).write_text(stamp + "\n")
    assert "cleaned" in _run(box).stdout


def test_an_UNWRITABLE_clean_up_mark_warns_and_the_run_still_succeeds(box):
    _due(box)
    _mkdir(_gc_mark(box))
    r = _run(box, TEPNA_GC_LIMIT_S="0.001")
    assert r.returncode == 0 and "could not record the failed clean-up" in r.stderr
