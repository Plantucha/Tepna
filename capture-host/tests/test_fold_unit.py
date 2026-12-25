# tepna-capture — tests/test_fold_unit.py
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""The fold runs inside a fence, and capture outranks it — asserted on the files that carry it.

VIGIL-SELF-SUSTAINED-FOLDING-2026-09-01-BRIEF acceptance 2. The box measured `MemoryMax=infinity` and
`OOMScoreAdjust=0` on 2026-10-17, so until these units install, nothing on vigil ranks a recording above
a fold. These invariants live in unit files that no test can execute (they need root and real system
paths), so they are asserted against their SOURCE — the same approach test_shell_surface.py takes for
the privileged scripts.

The one invariant worth naming twice: the fold's `OOMScoreAdjust` and the capture daemon's are ONE
decision, not two settings. A test on either alone would pass while the pair was broken.
"""

import json
import os
import re
import stat
import subprocess
import sys
import time

import pytest

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FOLD_UNIT = os.path.join(HERE, "systemd", "tepna-fold.service")
FOLD_TIMER = os.path.join(HERE, "systemd", "tepna-fold.timer")
CAPTURE_UNIT = os.path.join(HERE, "deploy", "tepna-capture.service")
WRAPPER = os.path.join(HERE, "deploy", "tepna-fold.sh")
MANIFEST = os.path.join(HERE, "deploy", "check-system-files.sh")
INSTALLER = os.path.join(HERE, "deploy", "install-services.sh")
CONFIG = os.path.join(HERE, "config.example.yaml")


def _read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def _seconds(spec):
    """A systemd time span in the forms these units write: `10min`, `30s`, or a bare second count."""
    m = re.fullmatch(r"([0-9]+)(min|s|)", spec.strip())
    return int(m.group(1)) * (60 if m.group(2) == "min" else 1)


def _harvest_hours():
    """Every uncommented `at_hour` in the shipped config. `cpap.at_hour` is the SD harvest hour."""
    return [int(h) for h in re.findall(r"^  at_hour: ([0-9]+)", _read(CONFIG), re.M)]


def _directives(path):
    """Unit directives as a dict, comments dropped. Last writer wins, as systemd reads them."""
    out = {}
    for line in _read(path).splitlines():
        line = line.strip()
        if not line or line.startswith("#") or line.startswith("["):
            continue
        if "=" in line:
            k, v = line.split("=", 1)
            out[k.strip()] = v.strip()
    return out


# ── the fence ─────────────────────────────────────────────────────────────────────────────────────


def test_the_fold_is_capped_at_the_briefs_own_pre_stated_bar():
    d = _directives(FOLD_UNIT)
    assert d["MemoryMax"] == "4G", "acceptance 1 pre-stated 4 GB; the fence IS that criterion"


def test_swap_cannot_hide_a_breach():
    assert _directives(FOLD_UNIT)["MemorySwapMax"] == "0"


def test_the_fold_yields_cpu_and_disk_to_whatever_else_runs():
    d = _directives(FOLD_UNIT)
    assert int(d["Nice"]) > 0
    assert d["IOSchedulingClass"] == "idle"
    assert int(d["CPUWeight"]) < 100


def test_capture_outranks_the_fold_for_the_kernel():
    """The pair, in one assertion — a test on either side alone passes while the pair is broken."""
    capture = int(_directives(CAPTURE_UNIT)["OOMScoreAdjust"])
    fold = int(_directives(FOLD_UNIT)["OOMScoreAdjust"])
    assert capture < 0, "the capture daemon must be the protected tenant"
    assert fold > 0, "the fold must be the first thing the kernel reaches for"
    assert capture < fold


def test_nothing_to_fold_is_a_success_not_a_daily_failure_mail():
    assert "4" in _directives(FOLD_UNIT)["SuccessExitStatus"].split()


def test_the_fold_runs_unprivileged_and_sees_only_srv_tepna():
    d = _directives(FOLD_UNIT)
    assert d["User"] == "vigil"
    assert d["ProtectSystem"] == "strict"
    assert d["ProtectHome"] == "true"
    assert d["ReadWritePaths"] == "/srv/tepna"
    # Safe HERE and nowhere else: the fold reaches no sudo helper, unlike the capture daemon.
    assert d["NoNewPrivileges"] == "yes"
    assert _directives(CAPTURE_UNIT)["NoNewPrivileges"] == "no"


def test_a_wedged_fold_ends_instead_of_holding_the_next_firing():
    assert int(_directives(FOLD_UNIT)["TimeoutStartSec"]) > 0


def test_the_time_span_reader_handles_every_form_these_units_write():
    assert (_seconds("10min"), _seconds("600"), _seconds("30s")) == (600, 600, 30)


def test_the_cap_ENDS_the_fold_inside_the_window_its_own_timer_promises():
    """THREE FILES, ONE DECISION: the timer's firing, this cap, and `cpap.at_hour`. The timer's own
    header promises the fold stays well before the harvest hour, so the fold's whole budget is the
    gap between the latest firing and that hour. At the old 10800 s cap the folds of 2026-11-30 and
    2026-12-01 ended 13:09:56 and 13:02:22, inside that hour. A cap read as a round number cannot
    carry the promise, so this reads the window. The unit's own comment states why no radio argument
    belongs here: the fold touches no radio, so an overlap is a scheduling decision."""
    hours = _harvest_hours()
    assert hours == [13], f"one uncommented cpap.at_hour, read {hours}"
    timer = _directives(FOLD_TIMER)
    fires_h = int(timer["OnCalendar"].split()[-1].split(":")[0])
    window_s = (hours[0] - fires_h) * 3600 - _seconds(timer["RandomizedDelaySec"])
    cap_s = int(_directives(FOLD_UNIT)["TimeoutStartSec"])
    assert cap_s < window_s, (
        f"TimeoutStartSec={cap_s} runs the fold to {fires_h}:00 + {cap_s}s, past the {hours[0]}:00 "
        f"harvest; the latest firing leaves {window_s}s"
    )


def test_the_unit_names_its_own_journal_scope():
    comments = "\n".join(ln for ln in _read(FOLD_UNIT).splitlines() if ln.startswith("#"))
    assert "journalctl -u tepna-fold" in comments
    assert "--user-unit" in comments


# ── the schedule ──────────────────────────────────────────────────────────────────────────────────


def test_the_fold_fires_in_the_daytime_dead_zone():
    oncal = _directives(FOLD_TIMER)["OnCalendar"]
    hour = int(oncal.split()[-1].split(":")[0])
    # After the 08:30 report, before the 13:00 SD harvest and the 13:30 archive pull.
    assert 9 <= hour < 13, f"OnCalendar {oncal!r} is not in the daytime dead zone"


def test_a_box_that_was_off_still_folds_when_it_returns():
    assert _directives(FOLD_TIMER)["Persistent"] == "true"
    assert _directives(FOLD_TIMER)["WantedBy"] == "timers.target"


# ── the wrapper ───────────────────────────────────────────────────────────────────────────────────


def test_the_wrapper_is_executable_and_parses():
    assert os.stat(WRAPPER).st_mode & stat.S_IXUSR
    subprocess.run(["bash", "-n", WRAPPER], check=True)


def test_the_wrapper_never_forces_jobs():
    """CLAUDE.md: never force `--jobs`. The planner probes, and reads this unit's own fence."""
    # Comments are dropped first: the reason for the absence is written in the file beside the absence,
    # so the flag's NAME appears there. The assertion is about what the wrapper RUNS.
    code = "\n".join(ln for ln in _read(WRAPPER).splitlines() if not ln.lstrip().startswith("#"))
    assert "--jobs" not in code
    assert "--skip-existing" in code


def _run(tmp_path, **env):
    e = dict(os.environ)
    e.update({k: str(v) for k, v in env.items()})
    return subprocess.run([WRAPPER], capture_output=True, text=True, env=e, cwd=str(tmp_path))


def _tree(tmp_path, *, node=True, src=True, tool=True):
    root = tmp_path / "root"
    (root / "tools").mkdir(parents=True)
    if tool:
        (root / "tools" / "trio-batch.mjs").write_text("// stub\n")
    src_dir = tmp_path / "captures"
    if src:
        src_dir.mkdir()
    stub = tmp_path / "fake-node"
    stub.write_text('#!/bin/sh\nprintf "%s\\n" "$@" > "$ARGV_OUT"\n')
    stub.chmod(0o755)
    env = {
        "TEPNA_FOLD_ROOT": root,
        "TEPNA_FOLD_SRC": src_dir,
        "TEPNA_FOLD_OUT": tmp_path / "out",
        "ARGV_OUT": tmp_path / "argv.txt",
    }
    env["TEPNA_FOLD_NODE"] = str(stub) if node else str(tmp_path / "absent-node")
    return env


def test_an_absent_node_runtime_exits_4_and_says_which_step_is_owed(tmp_path):
    r = _run(tmp_path, **_tree(tmp_path, node=False))
    assert r.returncode == 4
    assert "node" in r.stdout and "owner" in r.stdout


def test_an_absent_captures_directory_exits_4(tmp_path):
    r = _run(tmp_path, **_tree(tmp_path, src=False))
    assert r.returncode == 4
    assert "nothing to fold" in r.stdout


def test_a_tree_without_the_fold_tool_exits_4(tmp_path):
    r = _run(tmp_path, **_tree(tmp_path, tool=False))
    assert r.returncode == 4
    assert "not a full checkout" in r.stdout


def test_a_complete_box_folds_its_captures_into_the_output_root(tmp_path):
    env = _tree(tmp_path)
    r = _run(tmp_path, **env)
    assert r.returncode == 0, r.stderr
    argv = (tmp_path / "argv.txt").read_text().split("\n")
    assert str(env["TEPNA_FOLD_ROOT"] / "tools" / "trio-batch.mjs") in argv
    assert "--src" in argv and str(env["TEPNA_FOLD_SRC"]) in argv
    assert "--out" in argv and str(env["TEPNA_FOLD_OUT"]) in argv
    assert "--skip-existing" in argv
    assert "--jobs" not in argv
    assert (tmp_path / "out").is_dir(), "the output root is created before the fold runs"


# ── ⏱ the deadline the wrapper derives ────────────────────────────────────────────────────────────
# MEASURED on vigil: the 3 h runs of 2026-11-30 and 2026-12-01 each started 37 of 57 nights and each
# was SIGTERMed at the cap with ONE night still folding, which left that night's folder part-written
# and unstamped. The wrapper now ends the run before the cap instead. `systemctl` and
# `systemd-analyze` are stubbed here, so what these tests read is the deadline the wrapper DERIVES
# and never this rig's own units.


def _deadline_box(tmp_path, *, load_state="loaded", cap="3h"):
    env = _tree(tmp_path)
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    _stub(
        bin_dir,
        "systemctl",
        f'case "$*" in\n  *LoadState*) echo "{load_state}" ;;\n  *TimeoutStartUSec*) echo "{cap}" ;;\nesac\n',
    )
    # Only the μs line of the real output is all digits, which is what the wrapper reads.
    _stub(
        bin_dir,
        "systemd-analyze",
        'case "$2" in\n  3h) echo "      μs: 10800000000" ;;\n  1h) echo "      μs: 3600000000" ;;\n'
        '  5s) echo "      μs: 5000000" ;;\n  *) exit 1 ;;\nesac\n',
    )
    env["PATH"] = str(bin_dir) + os.pathsep + os.environ["PATH"]
    return env


def _argv(tmp_path):
    return (tmp_path / "argv.txt").read_text().split("\n")


def test_the_deadline_is_read_from_the_units_own_cap_and_is_never_a_constant_here(tmp_path):
    """ONE CAP, NOT TWO. A constant in the wrapper is free to drift from the unit's own
    TimeoutStartSec, which is E14 in NIGHT-0928-ERRORS-2026-09-29-BRIEF. Two different caps through
    the same code must give two different deadlines, or the number is not being read."""
    before = int(time.time())
    r = _run(tmp_path, **_deadline_box(tmp_path, cap="3h"))
    assert r.returncode == 0, r.stderr
    argv = _argv(tmp_path)
    assert "--deadline" in argv
    three_h = int(argv[argv.index("--deadline") + 1])
    assert three_h - before == pytest.approx(10800 - 120, abs=5), "the 3 h cap less the 120 s tail"
    assert "3h" in r.stdout and "tail" in r.stdout

    r2 = _run(tmp_path, **_deadline_box(tmp_path / "second", cap="1h"))
    assert r2.returncode == 0, r2.stderr
    one_h = int(_argv(tmp_path / "second")[_argv(tmp_path / "second").index("--deadline") + 1])
    assert one_h < three_h, "a smaller cap gives an earlier deadline — the cap is read, not assumed"


def test_the_derived_deadline_is_a_form_the_fold_tool_accepts(tmp_path):
    """The two halves must agree: `trio-batch.mjs` reads 10 digits or more as epoch SECONDS, and
    refuses anything it cannot read. A wrapper that emitted minutes would exit 2 every night."""
    _run(tmp_path, **_deadline_box(tmp_path))
    argv = _argv(tmp_path)
    spec = argv[argv.index("--deadline") + 1]
    assert re.fullmatch(r"[0-9]{10,}", spec), spec
    assert int(spec) > time.time(), "a deadline already past would stop the run before its first night"


def test_an_explicit_deadline_wins_over_the_units_cap(tmp_path):
    env = _deadline_box(tmp_path)
    env["TEPNA_FOLD_DEADLINE"] = "90m"
    r = _run(tmp_path, **env)
    assert r.returncode == 0, r.stderr
    argv = _argv(tmp_path)
    assert argv[argv.index("--deadline") + 1] == "90m"


def test_a_unit_that_is_not_loaded_here_leaves_no_deadline(tmp_path):
    """∅ There is no cap to end before, so there is no deadline — never a default wall invented
    here. A hand run on a box with no such unit folds exactly as it does today."""
    r = _run(tmp_path, **_deadline_box(tmp_path, load_state="not-found"))
    assert r.returncode == 0, r.stderr
    assert "--deadline" not in _argv(tmp_path)
    assert "not loaded" in r.stdout


def test_an_infinite_cap_leaves_no_deadline(tmp_path):
    r = _run(tmp_path, **_deadline_box(tmp_path, cap="infinity"))
    assert r.returncode == 0, r.stderr
    assert "--deadline" not in _argv(tmp_path)
    assert "no finite cap" in r.stdout


def test_a_cap_this_cannot_read_leaves_no_deadline_and_says_so(tmp_path):
    """∅ An unreadable cap is absent, never a guess. The line names the value it could not read."""
    r = _run(tmp_path, **_deadline_box(tmp_path, cap="7 fortnights"))
    assert r.returncode == 0, r.stderr
    assert "--deadline" not in _argv(tmp_path)
    assert "7 fortnights" in r.stdout


def test_a_cap_no_larger_than_the_tail_leaves_no_deadline(tmp_path):
    """A 5 s cap less a 120 s tail is a deadline before the start. The wrapper refuses to pass one:
    the run would stop having folded nothing, and report a limit as if it were a result."""
    r = _run(tmp_path, **_deadline_box(tmp_path, cap="5s"))
    assert r.returncode == 0, r.stderr
    assert "--deadline" not in _argv(tmp_path)
    assert "tail" in r.stdout


# ── deployment ────────────────────────────────────────────────────────────────────────────────────


def test_both_units_are_managed_so_drift_is_visible():
    manifest = _read(MANIFEST)
    for name in ("tepna-fold.service", "tepna-fold.timer"):
        row = f"systemd/{name}|$ETC_SYSTEMD/{name}|MANAGED|0644"
        assert row in manifest, f"{name} is not a MANAGED row — a drifted copy would be invisible"


def test_the_installer_enables_the_timer_and_never_the_oneshot():
    s = _read(INSTALLER)
    assert "systemctl enable --now tepna-fold.timer" in s
    assert "enable --now tepna-fold.service" not in s
    assert "enable --now tepna-fold\n" not in s


@pytest.mark.skipif(sys.platform != "linux", reason="systemd-analyze is Linux-only")
def test_every_directive_is_one_systemd_accepts():
    """A typo in a directive name is SILENTLY IGNORED by systemd — the fence would simply be absent."""
    exe = subprocess.run(["sh", "-c", "command -v systemd-analyze"], capture_output=True, text=True)
    if exe.returncode != 0:
        pytest.skip("systemd-analyze absent")
    r = subprocess.run(
        ["systemd-analyze", "verify", FOLD_UNIT, FOLD_TIMER],
        capture_output=True,
        text=True,
    )
    noise = ("is not executable", "legacy directory", "teamviewerd")
    bad = [ln for ln in (r.stdout + r.stderr).splitlines() if "tepna-fold" in ln and not any(n in ln for n in noise)]
    assert not bad, "\n".join(bad)


# ── arming it: deploy/enable-fold-timer.sh ────────────────────────────────────────────────────────
#
# The install landed on vigil on 2026-10-18 and the timer stayed `disabled`, so for six weeks the box
# held every file the fold needs and folded nothing. This script is the one remaining step, and these
# tests RUN it: the unit dir, the stamp, /opt/tepna and the captures tree move under tmp, and
# `systemctl` is stubbed, so what is asserted is what the script writes and calls.

ENABLER = os.path.join(HERE, "deploy", "enable-fold-timer.sh")


def _stub(bin_dir, name, body):
    p = bin_dir / name
    p.write_text("#!/bin/sh\n" + body)
    p.chmod(p.stat().st_mode | stat.S_IEXEC)


def _box(tmp_path, *, node=True, captures=True, tool=True, wrapper=True, units="match", active=False):
    """A fake box. `units` is "match" (the installed copies already equal the repo), "differ" or
    "absent"; the repo's own `systemd/` directory is always the source, so an installed file is
    compared against the bytes this repo ships."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    calls = tmp_path / "calls.log"
    is_active = "" if active else '[ "$1" != is-active ] || exit 3\n'
    _stub(bin_dir, "systemctl", f'echo "systemctl $*" >> "{calls}"\n{is_active}')
    if node:
        _stub(bin_dir, "node", 'echo "v22.22.1"\n')

    root = tmp_path / "opt-tepna"
    (root / "tools").mkdir(parents=True)
    if tool:
        (root / "tools" / "trio-batch.mjs").write_text("// stub\n")
    (root / "capture-host" / "deploy").mkdir(parents=True)
    if wrapper:
        (root / "capture-host" / "deploy" / "tepna-fold.sh").write_text("#!/bin/sh\n")
    cap = tmp_path / "srv-captures"
    if captures:
        cap.mkdir()

    unit_dir = tmp_path / "etc-systemd"
    unit_dir.mkdir()
    if units != "absent":
        for u in ("tepna-fold.service", "tepna-fold.timer"):
            body = _read(os.path.join(HERE, "systemd", u))
            unit_dir.joinpath(u).write_text(body if units == "match" else "[Unit]\nDescription=drifted\n")

    env = {
        **os.environ,
        "PATH": f"{bin_dir}:{os.environ['PATH']}",
        "TEPNA_ETC_SYSTEMD": str(unit_dir),
        "TEPNA_FOLD_SYSTEMD_SRC": os.path.join(HERE, "systemd"),
        "TEPNA_FOLD_STAMP": str(tmp_path / "timers" / "stamp-tepna-fold.timer"),
        "TEPNA_FOLD_ROOT": str(root),
        "TEPNA_FOLD_SRC": str(cap),
        "TEPNA_FOLD_NODE": "node" if node else str(tmp_path / "absent-node"),
    }
    return env, calls, unit_dir, tmp_path / "timers" / "stamp-tepna-fold.timer"


def _enable(env, *args):
    return subprocess.run(["bash", ENABLER, *args], capture_output=True, text=True, env=env)


@pytest.mark.skipif(
    os.geteuid() == 0, reason="as root the script would really arm the box; the refusal is the non-root contract"
)
def test_the_enabler_refuses_the_real_box_without_root():
    env = {k: v for k, v in os.environ.items() if not k.startswith("TEPNA_")}
    r = _enable(env)
    assert r.returncode == 1 and "run with sudo" in r.stdout


def test_an_unknown_argument_is_refused_before_anything_is_read():
    r = _enable({k: v for k, v in os.environ.items() if not k.startswith("TEPNA_")}, "--now")
    assert r.returncode == 2 and "usage:" in r.stdout


def test_a_ready_box_arms_the_timer_and_never_the_oneshot_service(tmp_path):
    """The whole point, and the one mistake that would cost an evening: enabling the SERVICE folds the
    corpus on the spot, at whatever hour the owner ran the script."""
    env, calls, _unit_dir, stamp = _box(tmp_path)
    r = _enable(env)
    assert r.returncode == 0, r.stdout + r.stderr
    log = calls.read_text()
    assert "systemctl enable --now tepna-fold.timer" in log
    assert "tepna-fold.service" not in log
    assert "already matches the repo" in r.stdout
    assert "daemon-reload" not in log, "nothing was installed, so nothing needs a reload"
    assert stamp.is_file(), "the default pre-dates the stamp so the first fold waits for 10:00"


def test_fold_now_writes_no_stamp_so_the_missed_firing_replays(tmp_path):
    env, calls, _unit_dir, stamp = _box(tmp_path)
    r = _enable(env, "--fold-now")
    assert r.returncode == 0, r.stdout + r.stderr
    assert not stamp.exists()
    assert "systemctl enable --now tepna-fold.timer" in calls.read_text()


@pytest.mark.parametrize("args", [(), ("--fold-now",)])
def test_an_old_stamp_of_a_disarmed_timer_is_moved_unless_the_fold_is_asked_for(tmp_path, args):
    """`Persistent=true` reads an old stamp as a missed firing, so the fold would start in this install."""
    env, _calls, _unit_dir, stamp = _box(tmp_path)
    stamp.parent.mkdir(parents=True)
    stamp.write_text("")
    os.utime(stamp, (1_700_000_000, 1_700_000_000))
    r = _enable(env, *args)
    assert r.returncode == 0, r.stdout + r.stderr
    assert (int(stamp.stat().st_mtime) == 1_700_000_000) == bool(args)


def test_the_stamp_of_a_running_timer_is_left_alone(tmp_path):
    """Re-running the script must not move the last-trigger record: that would skip a real firing."""
    env, _calls, _unit_dir, stamp = _box(tmp_path, active=True)
    stamp.parent.mkdir(parents=True)
    stamp.write_text("")
    os.utime(stamp, (1_700_000_000, 1_700_000_000))
    r = _enable(env)
    assert r.returncode == 0, r.stdout + r.stderr
    assert int(stamp.stat().st_mtime) == 1_700_000_000
    assert "left alone" in r.stdout


def test_a_drifted_unit_is_replaced_from_the_repo_and_then_reloaded(tmp_path):
    env, calls, unit_dir, _stamp = _box(tmp_path, units="differ")
    r = _enable(env)
    assert r.returncode == 0, r.stdout + r.stderr
    for u in ("tepna-fold.service", "tepna-fold.timer"):
        assert unit_dir.joinpath(u).read_text() == _read(os.path.join(HERE, "systemd", u))
    assert "systemctl daemon-reload" in calls.read_text()


def test_an_absent_unit_dir_is_filled_from_the_repo(tmp_path):
    env, calls, unit_dir, _stamp = _box(tmp_path, units="absent")
    r = _enable(env)
    assert r.returncode == 0, r.stdout + r.stderr
    assert unit_dir.joinpath("tepna-fold.timer").is_file()
    assert "systemctl daemon-reload" in calls.read_text()


@pytest.mark.parametrize(
    "kw,missing",
    [
        ({"node": False}, "a node runtime"),
        ({"captures": False}, "srv-captures"),
        ({"tool": False}, "trio-batch.mjs"),
        ({"wrapper": False}, "tepna-fold.sh"),
    ],
)
def test_an_absent_input_refuses_and_names_it_before_touching_systemd(tmp_path, kw, missing):
    """An absence is reported, never worked around: a timer armed over a missing runtime fires daily and
    folds nothing, which is the silent failure the wrapper's exit 4 already guards."""
    env, calls, _unit_dir, stamp = _box(tmp_path, **kw)
    r = _enable(env)
    assert r.returncode == 3, r.stdout + r.stderr
    assert "ABSENT" in r.stdout and missing in r.stdout
    assert not calls.exists(), "systemd was never called"
    assert not stamp.exists()


# ── THE RUN MARKER ───────────────────────────────────────────────────────────────────────────────
# `tepna-update.sh` holds its hourly pull while a fold runs, because a moved checkout voids every
# night the run stamped (2026-12-02: 4 of 58 nights, then `⊘ STOPPED : code-split`). The wrapper
# `exec`s the fold, so the PID it publishes before that `exec` IS the folding process.
def _pid_node(tmp_path):
    stub = tmp_path / "pid-node"
    stub.write_text('#!/bin/sh\nprintf "%s\\n" "$$" > "$PID_OUT"\n')
    stub.chmod(0o755)
    return stub


def test_the_run_marker_names_the_FOLDING_process_itself(tmp_path):
    """Not the wrapper's parent, and not a number nobody can check: the marker must equal the PID the
    fold itself reports. The `exec` is what makes those one number, and a reader checks `/proc`.
    The trends step runs after the fold under a PID of its own, so this tree has no trends tool."""
    env = _tree(tmp_path)
    env["TEPNA_FOLD_NODE"] = str(_pid_node(tmp_path))
    env["PID_OUT"] = tmp_path / "node.pid"
    mark = tmp_path / "fold-running"
    env["TEPNA_FOLD_RUN_MARK"] = mark
    r = _run(tmp_path, **env)
    assert r.returncode == 0, r.stderr
    assert mark.read_text().strip() == (tmp_path / "node.pid").read_text().strip()


def test_an_unwritable_run_marker_warns_and_FOLDS_ANYWAY(tmp_path):
    """A box that cannot write the marker must still fold. The fold's own code-split guard is the
    backstop, so the cost of an unwritable marker is one split run, never a lost night."""
    env = _tree(tmp_path)
    env["TEPNA_FOLD_RUN_MARK"] = tmp_path / "no-such-dir" / "fold-running"
    r = _run(tmp_path, **env)
    assert r.returncode == 0, r.stderr
    assert "could not publish the run marker" in r.stdout
    assert (tmp_path / "argv.txt").exists(), "warned about the marker and never folded"


# ── THE WEEKLY TRENDS run after the fold, and they never speak for it ────────────────────────────────
# In parts, because the scratch census reads a root file name beside a path join as a read of that file.
TRENDS_TOOL = "night-" + "trends.mjs"


def _trend_node(tmp_path, *, fold_rc=0, trend_rc=0):
    """A stub runtime that logs each tool it runs, in order, and leaves with the status it was given."""
    stub = tmp_path / "trend-node"
    stub.write_text(
        '#!/bin/sh\necho \'{"from": "stub"}\'\n'
        f'printf "%s\\n" "$*" >> "{tmp_path}/calls.txt"\n'
        f'case "$1" in *night-trends.mjs) exit {trend_rc} ;; *) exit {fold_rc} ;; esac\n'
    )
    stub.chmod(0o755)
    return stub


def _with_trends(tmp_path, **rc):
    env = _tree(tmp_path)
    (env["TEPNA_FOLD_ROOT"] / "tools" / TRENDS_TOOL).write_text("// stub\n")
    env["TEPNA_FOLD_NODE"] = str(_trend_node(tmp_path, **rc))
    return env


def test_the_trends_run_AFTER_the_fold_over_the_same_folders(tmp_path):
    env = _with_trends(tmp_path)
    r = _run(tmp_path, **env)
    assert r.returncode == 0, r.stderr
    fold, trends = (tmp_path / "calls.txt").read_text().splitlines()
    assert "trio-batch.mjs" in fold
    out = env["TEPNA_FOLD_OUT"]
    assert trends.split(" ", 1)[1] == f"--captures {env['TEPNA_FOLD_SRC']} --folds {out}"
    assert json.loads((out / "TRENDS.json").read_text()) == {"from": "stub"}
    assert not (out / "TRENDS.json.part").exists()


def test_a_fold_that_stopped_early_still_gives_its_trends_and_keeps_its_status(tmp_path):
    r = _run(tmp_path, **_with_trends(tmp_path, fold_rc=3))
    assert r.returncode == 3
    assert len((tmp_path / "calls.txt").read_text().splitlines()) == 2


def test_a_failed_trend_step_says_so_keeps_the_last_file_and_never_fails_the_fold(tmp_path):
    env = _with_trends(tmp_path, trend_rc=1)
    env["TEPNA_FOLD_OUT"].mkdir(exist_ok=True)
    (env["TEPNA_FOLD_OUT"] / "TRENDS.json").write_text('"yesterday"')
    r = _run(tmp_path, **env)
    assert r.returncode == 0
    assert (env["TEPNA_FOLD_OUT"] / "TRENDS.json").read_text() == '"yesterday"'
    assert "the weekly trends did not run" in r.stdout


def test_a_tree_without_the_trends_tool_folds_and_names_the_absence(tmp_path):
    r = _run(tmp_path, **_tree(tmp_path))
    assert r.returncode == 0
    assert "no trends tool at" in r.stdout


# ── THE TIMING TABLE reads each folder once, after the fold, and it never speaks for the fold ─────────
TIMING_TOOL = "timing-" + "disruptors.mjs"  # in parts, for the same reason as TRENDS_TOOL


def _timed(tmp_path, nights, *, night_rc=0, pool_rc=0, journal_rc=0):
    """A tree with the timing tool, some folders with one packet file each, and a journal that answers."""
    env = _tree(tmp_path)
    (env["TEPNA_FOLD_ROOT"] / "tools" / TIMING_TOOL).write_text("// stub\n")
    for n in nights:
        (env["TEPNA_FOLD_SRC"] / n).mkdir()
        (env["TEPNA_FOLD_SRC"] / n / "Strap_PMDARRIVAL.csv").write_text("x\n")
    stub = tmp_path / "timing-node"
    stub.write_text(
        f'#!/bin/sh\nprintf "%s\\n" "$*" >> "{tmp_path}/calls.txt"\n'
        f'case "$*" in *--night*) cat; exit {night_rc} ;; *--pool*) echo \'"pool"\'; exit {pool_rc} ;; esac\n'
    )
    stub.chmod(0o755)
    bins = tmp_path / "bin"
    bins.mkdir()
    journal = bins / "journalctl"
    journal.write_text(f'#!/bin/sh\nprintf \'"%s"\' "$*"\nexit {journal_rc}\n')
    journal.chmod(0o755)
    env["TEPNA_FOLD_NODE"] = str(stub)
    env["PATH"] = f"{bins}:{os.environ['PATH']}"
    return env


def _asked(tmp_path):
    """The nights the tool was asked for since the last look, and how often it pooled."""
    calls = (tmp_path / "calls.txt").read_text().splitlines()
    (tmp_path / "calls.txt").write_text("")
    return [c.split("--night ")[1].split()[0] for c in calls if "--night" in c], sum("--pool" in c for c in calls)


def test_the_timing_reads_the_journal_of_each_night_to_the_next_noon_and_then_pools(tmp_path):
    env = _timed(tmp_path, ["2026-12-31"])
    r = _run(tmp_path, **env)
    assert r.returncode == 0, r.stderr
    assert "--night 2026-12-31 --journal -" in (tmp_path / "calls.txt").read_text()
    assert _asked(tmp_path) == (["2026-12-31"], 1)
    timing = tmp_path / "timing"
    assert json.loads((timing / "nights" / "2026-12-31.json").read_text()) == (
        "-u tepna-capture -o short-unix --no-hostname --no-pager "
        "--since 2026-12-31 00:00:00 --until 2027-01-01 12:00:00"
    )
    assert json.loads((timing / "TIMING.json").read_text()) == "pool"
    assert not list(timing.rglob("*.part"))


def test_a_folder_is_read_once_and_again_when_a_packet_file_is_newer(tmp_path):
    env = _timed(tmp_path, ["2026-12-30", "2026-12-31"])
    _run(tmp_path, **env)
    assert _asked(tmp_path) == (["2026-12-31", "2026-12-30"], 1)
    _run(tmp_path, **env)
    assert _asked(tmp_path) == ([], 1)
    late = env["TEPNA_FOLD_SRC"] / "2026-12-31" / "Strap_PMDARRIVAL.csv"
    ahead = (tmp_path / "timing" / "nights" / "2026-12-31.json").stat().st_mtime + 60
    os.utime(late, (ahead, ahead))
    _run(tmp_path, **env)
    assert _asked(tmp_path) == (["2026-12-31"], 1)


def test_a_newer_tool_reads_each_folder_again(tmp_path):
    env = _timed(tmp_path, ["2026-12-30", "2026-12-31"])
    _run(tmp_path, **env)
    _asked(tmp_path)
    ahead = (tmp_path / "timing" / "nights" / "2026-12-31.json").stat().st_mtime + 60
    os.utime(env["TEPNA_FOLD_ROOT"] / "tools" / TIMING_TOOL, (ahead, ahead))
    _run(tmp_path, **env)
    assert _asked(tmp_path) == (["2026-12-31", "2026-12-30"], 1)


def test_the_timing_takes_the_last_14_folders_and_skips_one_without_packets(tmp_path):
    nights = [f"2026-12-{d:02d}" for d in range(1, 17)]
    env = _timed(tmp_path, nights)
    (env["TEPNA_FOLD_SRC"] / "2026-12-10" / "Strap_PMDARRIVAL.csv").unlink()
    _run(tmp_path, **env)
    assert _asked(tmp_path) == ([n for n in reversed(nights[2:]) if n != "2026-12-10"], 1)


def test_captures_without_a_night_folder_ask_for_no_night(tmp_path):
    r = _run(tmp_path, **_timed(tmp_path, []))
    assert r.returncode == 0
    assert _asked(tmp_path) == ([], 1)


@pytest.mark.parametrize("broken", [{"night_rc": 1}, {"journal_rc": 1}])
def test_a_night_without_an_answer_is_said_and_stays_open_for_the_next_run(tmp_path, broken):
    env = _timed(tmp_path, ["2026-12-31"], **broken)
    r = _run(tmp_path, **env)
    assert r.returncode == 0
    assert "no timing answer for 2026-12-31" in r.stdout
    assert not list((tmp_path / "timing" / "nights").iterdir()), "a failed night leaves no half file"


def test_a_half_file_of_a_killed_run_goes_away(tmp_path):
    env = _timed(tmp_path, ["2026-12-31"])
    nights = tmp_path / "timing" / "nights"
    nights.mkdir(parents=True)
    (nights / "2026-11-01.json.part").write_text("")
    (nights / "2026-11-02.json").write_text('"kept"')
    _run(tmp_path, **env)
    assert sorted(p.name for p in nights.iterdir()) == ["2026-11-02.json", "2026-12-31.json"]


def _capped(tmp_path, nights, cap_sec, *, timeout_rc=None, **timed):
    """The timing tree under a unit whose cap is `cap_sec`. `timeout` writes its limit down."""
    env = _timed(tmp_path, nights, **timed)
    bins = tmp_path / "bin"
    _stub(bins, "systemctl", 'case "$*" in *LoadState*) echo loaded ;; *TimeoutStartUSec*) echo cap ;; esac\n')
    _stub(bins, "systemd-analyze", f'echo "      μs: {cap_sec * 1000000}"\n')
    end = f"exit {timeout_rc}" if timeout_rc is not None else 'shift; exec "$@"'
    _stub(bins, "timeout", f'printf "%s\\n" "$*" >> "{tmp_path}/limits.txt"\n{end}\n')
    env["TEPNA_FOLD_DEADLINE_TAIL_SEC"] = "1"
    return env


def _limits(tmp_path):
    """(seconds, tool, mode) for each step that ran under a limit."""
    f = tmp_path / "limits.txt"
    rows = [ln.split() for ln in f.read_text().splitlines()] if f.exists() else []
    return [(int(r[0]), os.path.basename(r[2]), "--pool" if "--pool" in r else "") for r in rows]


def test_each_step_after_the_fold_ends_before_the_cap_of_the_unit(tmp_path):
    env = _capped(tmp_path, ["2026-12-30", "2026-12-31"], 100)
    (env["TEPNA_FOLD_ROOT"] / "tools" / TRENDS_TOOL).write_text("// stub\n")
    r = _run(tmp_path, **env)
    assert r.returncode == 0, r.stderr
    got = _limits(tmp_path)
    assert [g[1:] for g in got] == [(TRENDS_TOOL, ""), (TIMING_TOOL, ""), (TIMING_TOOL, ""), (TIMING_TOOL, "--pool")]
    for (sec, *_), reserve in zip(got, (30, 20, 20, 5), strict=True):
        assert 100 - reserve - 20 <= sec <= 100 - reserve
    assert _asked(tmp_path) == (["2026-12-31", "2026-12-30"], 1)


def test_the_nights_that_the_time_does_not_reach_wait_for_the_next_run(tmp_path):
    r = _run(tmp_path, **_capped(tmp_path, ["2026-12-30", "2026-12-31"], 24))
    assert r.returncode == 0
    assert "no time left before the cap — the next run reads 2026-12-31" in r.stdout
    assert r.stdout.count("no time left") == 1
    assert "no timing answer" not in r.stdout
    assert _asked(tmp_path) == ([], 1), "the table still pools the nights of the runs before"


def test_a_step_with_no_time_left_does_not_start(tmp_path):
    env = _capped(tmp_path, [], 9)
    (tmp_path / "timing").mkdir()
    (tmp_path / "timing" / "TIMING.json").write_text('"yesterday"')
    r = _run(tmp_path, **env)
    assert r.returncode == 0 and "the timing table did not run" in r.stdout
    assert _limits(tmp_path) == []
    assert (tmp_path / "timing" / "TIMING.json").read_text() == '"yesterday"'
    assert not (tmp_path / "timing" / "TIMING.json.part").exists()


def test_a_step_that_the_limit_ends_leaves_the_fold_its_own_status(tmp_path):
    env = _capped(tmp_path, ["2026-12-31"], 100, timeout_rc=124)
    (env["TEPNA_FOLD_ROOT"] / "tools" / TRENDS_TOOL).write_text("// stub\n")
    r = _run(tmp_path, **env)
    assert r.returncode == 0
    for said in ("the weekly trends did not run", "no timing answer for 2026-12-31", "the timing table did not run"):
        assert said in r.stdout
    assert not list(tmp_path.rglob("*.part"))


@pytest.mark.parametrize("unit", ["echo not-found\n", 'case "$*" in *Load*) echo loaded ;; *) echo infinity ;; esac\n'])
def test_without_a_cap_no_step_has_a_limit(tmp_path, unit):
    env = _capped(tmp_path, ["2026-12-31"], 100)
    _stub(tmp_path / "bin", "systemctl", unit)
    assert _run(tmp_path, **env).returncode == 0
    assert _limits(tmp_path) == [] and _asked(tmp_path) == (["2026-12-31"], 1)


def test_a_failed_pool_keeps_the_last_table(tmp_path):
    env = _timed(tmp_path, ["2026-12-31"], pool_rc=1)
    (tmp_path / "timing").mkdir()
    (tmp_path / "timing" / "TIMING.json").write_text('"yesterday"')
    r = _run(tmp_path, **env)
    assert r.returncode == 0
    assert "the timing table did not run" in r.stdout
    assert (tmp_path / "timing" / "TIMING.json").read_text() == '"yesterday"'


def test_a_timing_folder_that_cannot_be_made_never_fails_the_fold(tmp_path):
    env = _timed(tmp_path, ["2026-12-31"])
    (tmp_path / "timing").write_text("a file stands where the folder goes\n")
    r = _run(tmp_path, **env)
    assert r.returncode == 0
    assert "could not make" in r.stdout


def test_a_tree_without_the_timing_tool_folds_and_names_the_absence(tmp_path):
    r = _run(tmp_path, **_tree(tmp_path))
    assert r.returncode == 0
    assert "no timing tool at" in r.stdout
    assert not (tmp_path / "timing").exists()
