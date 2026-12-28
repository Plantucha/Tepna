# tepna-capture — tests/test_check_script.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`check.sh` — the one command that cannot silently omit a gate.

CAPTURE-HOST-SUBPROCESS-SURFACE-FOLLOWUPS §5. `pytest --cov` printing 100 % while `ruff` failed on the
next line happened twice — #852 and again in #880, same defect, same position — because there was no
single local invocation that ran both. §5 proposed a pre-commit hook; this is the aggregate instead
(see check.sh's header for why), and an aggregate gate that is itself ungated would be the joke.

The property under test is NOT "it runs three things". It is **every gate runs even after one fails, and
the verdict comes from the collected exit codes**. A script that stopped at the first failure would still
look correct in a green run and would still let you fix ruff, re-run, and only then find the suite red —
the exact loop that cost two PRs. So the tests below drive it with a FAILING gate and assert the later
ones still executed.

The real gates take ~11 minutes, so they are stubbed on PATH. That is the point of the isolation, not a
shortcut: what is being tested is check.sh's own control flow, not pytest's.
"""

import pathlib
import shlex
import re
import os
import shutil
import stat
import json
import subprocess
import sys

import pytest

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CHECK = os.path.join(HERE, "check.sh")


def _write_exec(path, body):
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(body)
    os.chmod(path, os.stat(path).st_mode | stat.S_IEXEC | stat.S_IXGRP | stat.S_IXOTH)


# The interpreter THIS suite runs under, for the stub below. `python3` from PATH is not it, and
# under the mutation gate only this one can import the transformed module's `mutmut`.
_PY = shlex.quote(sys.executable)


def _sandbox(
    tmp_path,
    *,
    ruff_rc=0,
    format_rc=0,
    shellcheck_rc=0,
    pytest_rc=0,
    mypy_found=0,
    mypy_line=None,
    mypy_mod=True,
    timeout_plugin=True,
    runtime_deps=True,
    ruff_mod=True,
    cov_plugin=True,
    unwired_rc=0,
    unwired_object="PASS",
    covscope_rc=0,
    covscope_object="PASS",
    adoption_rc=0,
    astgrep_rc=0,
    astgrep_installed=True,
    node_present=True,
    adoption_root=None,
):
    """A PATH where each gate is a stub that records that it ran and exits as scripted.

    ⚠️ `mypy_found` DEFAULTS TO A CLEAN COUNT, and did not until 2026-10-20. The default used to script
    mypy printing NOTHING, which is an abort — tenable only while the mypy leg could not fail the run.
    `mypy-ratchet` blocks on that state now, so a default of "no summary line" would have made every
    test here assert over a gate failing for a reason it never meant to plant. A default sandbox is a
    GREEN tree, and a green tree's mypy prints a count."""
    binn = tmp_path / "bin"
    binn.mkdir()
    log = tmp_path / "ran.log"
    # `find_unwired.py` is a tool of OURS that WRITES ITS OWN `tepna.verdict/1` (to --verdict-out), and
    # check.sh reads that object, not its exit code. The stub writes the scripted kind of object —
    # "PASS", "FAIL", "WRONG_GATE" or "NONE" (writes nothing: the crash / old-tool shape) — and exits
    # `unwired_rc`. It runs under THIS interpreter for the same reason checkverdict.py does (see below).
    _write_exec(
        str(binn / "unwired_stub.py"),
        f"""import sys
sys.path.insert(0, {HERE!r})
import verdict as VD

rc, kind = int(sys.argv[1]), sys.argv[2]
args = sys.argv[3:]
out = args[args.index("--verdict-out") + 1] if "--verdict-out" in args else None  # an invocation without the flag writes nothing
crit = {{"name": "unexplained_findings_plus_spent_suppressions", "threshold": 0, "unit": "findings", "direction": "eq"}}
if kind != "NONE" and out:
    failing = kind == "FAIL"
    VD.write(
        out,
        VD.make(
            gate="not-find-unwired" if kind == "WRONG_GATE" else "find-unwired",
            status="FAIL" if failing else "PASS",
            population={{"checked": 3, "eligible": 3, "excluded": 0}},
            criterion=crit,
            result={{"unexplained": 1 if failing else 0}},
            evidence=["capture-host/tools/find_unwired.py"],
            reason="1 unexplained finding(s)" if failing else None,
            tool="capture-host/tools/find_unwired.py",
        ),
    )
sys.exit(rc)
""",
    )

    # `covscope` is the second tool of OURS that publishes its own object, and the one whose REFUSAL
    # (exit 2, no readable coverage data) must not read like a finding. Same four scripted kinds as the
    # unwired stub, plus "UNKNOWN" — the refusal shape, which only this child has.
    _write_exec(
        str(binn / "covscope_stub.py"),
        f"""import sys
sys.path.insert(0, {HERE!r})
import verdict as VD

rc, kind = int(sys.argv[1]), sys.argv[2]
args = sys.argv[3:]
out = args[args.index("--verdict-out") + 1] if "--verdict-out" in args else None
crit = {{"name": "tools_absent_from_the_coverage_report_without_a_pin", "threshold": 0, "unit": "files", "direction": "lte"}}
if kind != "NONE" and out:
    status = {{"PASS": "PASS", "WRONG_GATE": "PASS", "FAIL": "FAIL"}}.get(kind, "UNKNOWN")
    VD.write(
        out,
        VD.make(
            gate="not-covscope" if kind == "WRONG_GATE" else "capture-host-coverage-scope",
            status=status,
            population={{"checked": 14, "eligible": 14, "excluded": 0}} if kind != "UNKNOWN" else {{"checked": 0, "eligible": 0, "excluded": 0}},
            criterion=crit,
            result=None if kind == "UNKNOWN" else {{"findings": 1 if kind == "FAIL" else 0}},
            evidence=["capture-host/tools/covscope.py"],
            reason={{"FAIL": "1 absent from the coverage report with no pin", "UNKNOWN": "no coverage data to read"}}.get(kind),
            tool="capture-host/tools/covscope.py",
        ),
    )
sys.exit(rc)
""",
    )

    # `mypy_found` scripts the SUMMARY LINE, not a line count: check.sh reads the count off mypy's
    # own "Found N errors" line, because the output also carries `note:` lines and counting those
    # would drift from the number the baseline describes.
    # `mypy_line` plants a summary line VERBATIM — the clean-run shape ("Success: no issues found in N
    # source files") and the shapes that must stay NO COUNT are only expressible as the exact bytes.
    mypy_emit = (
        f"echo {mypy_line!r}"
        if mypy_line is not None
        else f'echo "Found {mypy_found} errors in 3 files (checked 300 source files)"'
        if mypy_found is not None
        else "true"
    )
    # One fake `python` dispatching on `-m <tool>`; check.sh invokes ruff and pytest through $PYTHON.
    _write_exec(
        str(binn / "fakepy"),
        f"""#!/usr/bin/env bash
for a in "$@"; do
  case "$a" in
    # The plugin PROBE, scripted: this fake exits 0 for any arg it does not match, so a MISSING
    # pytest-timeout would otherwise be unrepresentable here and the announcement untestable.
    "import pytest_timeout") exit {0 if timeout_plugin else 1} ;;
    # The RUNTIME-requirements probe (bleak): absent, the mypy count is not the baseline's quantity.
    "import bleak") exit {0 if runtime_deps else 1} ;;
    # The mypy PRESENCE probe. An absent tool is not a failing gate, and the ratchet below must not
    # convict over one — unscriptable until this dispatch existed, because the fallthrough exits 0.
    "import mypy") exit {0 if mypy_mod else 1} ;;
    # The PREFLIGHT probes. These two absences are the ones no exit code can report honestly — ruff's
    # absent-module exit 1 is also its "violations found" code — so the script refuses before any gate.
    "import ruff") exit {0 if ruff_mod else 1} ;;
    "import pytest_cov") exit {0 if cov_plugin else 1} ;;
    # ⚠️ `ruff` SERVES TWO GATES since 2026-10-05 — `ruff check .` and `ruff format --check .` — and a
    # single stub for both is a harness that cannot tell them apart. It showed up as arithmetic: the
    # "every failing gate is named" test planted TWO failures and the summary reported THREE, because
    # one `ruff_rc=1` reddened both legs. Dispatching on the subcommand keeps each test's plant equal to
    # what it meant to plant, and lets a future divergence between the two legs be expressed at all.
    ruff)
      case " $* " in
        *" format "*) echo format >> "{log}"; exit {format_rc} ;;
        *)            echo ruff   >> "{log}"; exit {ruff_rc} ;;
      esac
      ;;
    pytest) echo pytest >> "{log}"; exit {pytest_rc} ;;
    mypy)   {mypy_emit}; exit 0 ;;   # NOT logged: `ran` is the BLOCKING gate set, and mypy is advisory
    # The verdict writer runs for REAL — it is what the object tests read. It must run under THIS
    # interpreter, never `python3` from PATH. `checkverdict.py` imports `verdict.py`, and under the
    # mutation gate that module is mutmut's transformed copy, which imports `mutmut` at module
    # scope. Only the interpreter running this suite has it. Measured 2026-10-12: with `python3`
    # here, every mutant of `verdict.py` read as UNDECIDED and `mutate_diff` refused the whole
    # diff (exit 2) — a ModuleNotFoundError inside the writer, which the shell reports as
    # "verdict: NOT WRITTEN" and this test reads as a missing file.
    checkverdict.py) exec {_PY} "$@" ;;
    *find_unwired.py) exec {_PY} "{binn}/unwired_stub.py" {unwired_rc} {unwired_object} "$@" ;;
    *covscope.py) exec {_PY} "{binn}/covscope_stub.py" {covscope_rc} {covscope_object} "$@" ;;
  esac
done
exit 0
""",
    )
    _write_exec(
        str(binn / "shellcheck"),
        f"""#!/usr/bin/env bash
echo shellcheck >> "{log}"
exit {shellcheck_rc}
""",
    )
    # `node` also runs the ASTGREP leg, so the stub names the leg from the tool it was handed.
    # `node` is the ADOPTION leg's interpreter, and that leg's real run reads a registry outside this
    # lane (tools/verdict-adoption.json, 7 s for the capture-host slice). The stub logs and exits as
    # scripted, so what these tests measure is check.sh's control flow — the bargain every stub here makes.
    _write_exec(
        str(binn / "node"),
        f"""#!/usr/bin/env bash
case "$1" in
  */astgrep-gate.mjs) echo astgrep >> "{log}"; exit {astgrep_rc} ;;
esac
echo adoption >> "{log}"
exit {adoption_rc}
""",
    )
    env = dict(os.environ)
    env["PATH"] = f"{binn}{os.pathsep}{env['PATH']}"
    env["PYTHON"] = str(binn / "fakepy")
    env["CHECK_VERDICT_OUT"] = str(tmp_path / "check-verdict.json")  # never the real tree's file
    env["UNWIRED_VERDICT_OUT"] = str(tmp_path / "unwired-verdict.json")  # …nor the real tree's unwired object
    env["COVSCOPE_VERDICT_OUT"] = str(tmp_path / "covscope-verdict.json")  # …nor the real tree's covscope object
    env["MYPY_OUT"] = str(tmp_path / "mypy-latest.txt")  # per sandbox: eight boxes, eight files
    # TWO ABSENCES, SCRIPTED TWO WAYS, because check.sh answers them differently. `command -v` resolves
    # $NODE, so an absolute path to a file that does not exist is a box with no node. `adoption_root`
    # is the other one — a checkout carrying no registry, which one worktree on the capture box really
    # is (measured 2026-11-05: a full tree from 2026-09-07, node 22 present, no registry file).
    env["NODE"] = str(binn / ("node" if node_present else "node-is-not-installed-here"))
    if adoption_root is None:
        # The sandbox brings its own registry, as it brings its own tools. The mutation scratch is a copy
        # of this lane alone, so the default `..` holds no registry there and the leg reads an absence.
        adoption_root = tmp_path / "registry-root"
        (adoption_root / "tools").mkdir(parents=True, exist_ok=True)
        for ext in ("mjs", "json"):
            (adoption_root / "tools" / f"verdict-adoption.{ext}").write_text("{}\n")
        # A stand-in and no read of the real file, so its name is built: the static scan of root reads
        # (`mutation_diff.root_reads`) takes a whole literal here for a file this suite opens.
        for stem in ("astgrep-gate",):
            (adoption_root / "tools" / f"{stem}.mjs").write_text("{}\n")
        if astgrep_installed:
            (adoption_root / "node_modules" / ".bin").mkdir(parents=True, exist_ok=True)
            _write_exec(str(adoption_root / "node_modules" / ".bin" / "ast-grep"), "#!/bin/sh\nexit 0\n")
    env["ADOPTION_ROOT"] = str(adoption_root)
    return env, log


def _run(tmp_path, **rcs):
    env, log = _sandbox(tmp_path, **rcs)
    p = subprocess.run([CHECK], env=env, capture_output=True, text=True, timeout=120)
    ran = log.read_text().split() if log.exists() else []
    return p, ran


def test_all_green_exits_zero_and_runs_every_observable_blocking_gate(tmp_path):
    p, ran = _run(tmp_path)
    assert p.returncode == 0, p.stdout + p.stderr
    # `format` JOINED THE BLOCKING SET on 2026-10-05 (owner: "Add formatter."), so every pin on the
    # gate SHAPE moves with it. Updated deliberately, which is what these pins are for.
    assert set(ran) == {"ruff", "format", "shellcheck", "pytest", "adoption", "astgrep"}, ran
    assert "all gates green" in p.stdout


@pytest.mark.parametrize("missing_tools", [False, True])
def test_the_object_of_the_run_before_is_gone_before_the_first_child(tmp_path, missing_tools):
    """A kill, or a writer that fails, left the PASS of the run before in place (read 49, C1). The writer
    is a stub that writes nothing, so any object that stays is the old one."""
    env, _ = _sandbox(tmp_path, ruff_mod=not missing_tools)
    old = tmp_path / "check-verdict.json"
    old.write_text('{"status": "PASS"}')
    lane = tmp_path / "lane"
    lane.mkdir()
    shutil.copy(CHECK, lane / "check.sh")  # no checkverdict.py beside it, so the write fails
    p = subprocess.run([str(lane / "check.sh")], env=env, capture_output=True, text=True, timeout=120)
    assert "verdict: NOT WRITTEN" in p.stdout
    assert not old.exists()


def test_a_failing_ruff_does_not_stop_pytest_from_running(tmp_path):
    """THE regression. #852/#880 were 'ruff red, suite green' — if ruff aborted the run, the operator
    would fix ruff, re-run, and meet the suite's verdict only on the second pass."""
    p, ran = _run(tmp_path, ruff_rc=1)
    assert p.returncode != 0
    assert "pytest" in ran, f"pytest never ran after ruff failed: {ran}"
    assert "shellcheck" in ran, ran


def test_a_failing_pytest_still_reports_the_other_gates(tmp_path):
    p, ran = _run(tmp_path, pytest_rc=1)
    assert p.returncode != 0
    # `format` JOINED THE BLOCKING SET on 2026-10-05 (owner: "Add formatter."), so every pin on the
    # gate SHAPE moves with it. Updated deliberately, which is what these pins are for.
    assert set(ran) == {"ruff", "format", "shellcheck", "pytest", "adoption", "astgrep"}, ran


def test_every_failing_gate_is_named_in_the_verdict_not_just_the_first(tmp_path):
    """A summary that names one of three failures sends you round the loop twice more."""
    p, _ = _run(tmp_path, ruff_rc=1, pytest_rc=1)
    assert p.returncode != 0
    out = p.stdout
    assert "ruff" in out and "pytest" in out
    assert "2 gate(s) failed" in out, out


def test_the_verdict_is_not_readable_off_the_tail_alone(tmp_path):
    """CLAUDE.md §4b: never read a verdict off a tail. A green tail with a non-zero exit is the trap, so
    the exit code must disagree with any optimistic last line — here there is none, and rc says so."""
    p, _ = _run(tmp_path, shellcheck_rc=1)
    assert p.returncode != 0
    assert "all gates green" not in p.stdout


def test_it_reports_the_actual_exit_code_of_a_failing_gate(tmp_path):
    p, _ = _run(tmp_path, pytest_rc=3)
    assert "exit 3" in p.stdout, p.stdout


def test_check_sh_is_executable_and_shebanged():
    """The mode GIT RECORDS, not the working tree's.

    `os.access(X_OK)` alone was not enough and CI proved it: the primary checkout lives on an ntfs3
    volume with `core.fileMode=false`, so a local `chmod +x` sets the on-disk bit and git records
    100644 anyway. The file was executable here, unexecutable in the clone, and every run of this
    script in CI died with PermissionError while this test passed locally. The committed mode is the
    only one that reaches anybody else — fix with `git update-index --chmod=+x`.
    """
    out = subprocess.run(
        ["git", "ls-files", "-s", "--", os.path.basename(CHECK)], cwd=HERE, capture_output=True, text=True, timeout=30
    )
    assert out.returncode == 0 and out.stdout.strip(), (
        "could not read the committed mode from git — an unverifiable mode is the gap itself, "
        f"not a reason to skip: {out.stderr}"
    )
    mode = out.stdout.split()[0]
    assert mode == "100755", (
        f"check.sh is committed as {mode}, not 100755 — it will be non-executable for everyone who "
        "clones. `chmod` alone does not fix this where core.fileMode=false; use "
        "`git update-index --chmod=+x capture-host/check.sh`"
    )
    with open(CHECK, encoding="utf-8") as fh:
        assert fh.readline().startswith("#!"), "check.sh needs a shebang"


def test_it_actually_names_all_three_gates(monkeypatch):
    """Non-vacuity for the stubs above: if check.sh stopped invoking a real gate by name, the sandbox
    would happily report the remaining two as a clean run."""
    src = open(CHECK, encoding="utf-8").read()
    for gate in ("ruff check", '"$SC" --severity=style', "pytest -q --cov"):
        assert gate in src, f"check.sh no longer runs {gate!r}"
    assert "--cov-fail-under=100" in src, "the coverage floor must stay in the aggregate"
    # shellcheck is resolved BESIDE THE INTERPRETER first (the test_shell_surface.py rule), then PATH.
    # A bare `shellcheck` here exited 127 on a box whose only gap was the undeclared wheel (2026-09-06),
    # and the 127 read as "not installed" four times. The fallback must stay bare so a genuinely
    # missing tool still fails visibly instead of being pointed at a path that does not exist.
    assert '"$(dirname "$PY")/shellcheck"' in src, "shellcheck must be looked up beside $PY first"
    assert "|| SC=shellcheck" in src, "the PATH fallback keeps a missing tool visible (127)"


# ── the per-test bound: a hang must have a verdict, and a missing bound must have a voice ────────


def test_the_per_test_bound_is_passed_to_pytest(tmp_path):
    """The bound itself. Without it a hanging test has no upper limit — measured 2026-09-24 as a
    four-hour 99 %-CPU run for an already-merged PR, with no exit code and no failing test."""
    env, _ = _sandbox(tmp_path)
    env["PYTEST_TIMEOUT_S"] = "77"
    p = subprocess.run([CHECK], env=env, capture_output=True, text=True, timeout=120)
    assert p.returncode == 0, p.stdout + p.stderr
    src = open(CHECK, encoding="utf-8").read()
    assert '--timeout="$PYTEST_TIMEOUT_S"' in src, "the bound must reach pytest, not merely be defined"
    assert 'PYTEST_TIMEOUT_S="${PYTEST_TIMEOUT_S:-' in src, "and stay overridable for a slow box"


def test_the_gate_starts_at_most_eight_workers():
    """One worker for each core let several gates load the rig past 100, and the per-test bound then
    failed tests with no defect. The cap must be on the line that pytest reads, and stay overridable."""
    src = open(CHECK, encoding="utf-8").read()
    assert 'PYTEST_MAX_WORKERS="${PYTEST_MAX_WORKERS:-8}"' in src
    line = next(ln for ln in src.splitlines() if ln.startswith("XDIST=()"))
    assert '(-n auto --maxprocesses="$PYTEST_MAX_WORKERS")' in line
    run = next(ln for ln in src.splitlines() if ln.startswith('run_gate "pytest"'))
    assert '"${XDIST[@]}"' in run


def test_a_MISSING_bound_is_ANNOUNCED_not_silent(tmp_path):
    """The plant, and the whole difference from the `XDIST` line above it: a venv without xdist runs
    the identical gate slower, so silence is honest there. A venv without pytest-timeout runs it with
    NO BOUND, and a guard that is absent and says nothing is the defect the bound exists to fix."""
    env, _ = _sandbox(tmp_path, timeout_plugin=False)
    p = subprocess.run([CHECK], env=env, capture_output=True, text=True, timeout=120)
    out = p.stdout + p.stderr
    assert "pytest-timeout ABSENT" in out, out[-2000:]
    assert "no verdict" in out, "it must say WHAT is lost, not merely that a package is missing"
    assert p.returncode == 0, "and it is a warning, not a gate failure — a contributor can still run it"


def test_the_bound_agrees_with_the_one_CI_runs():
    """TWO invocations, ONE number. CI runs its own `pytest` line (not check.sh), so the bound is
    written twice — the same shape as the mutmut pin, which lives in requirements-dev.txt AND in the
    workflow with a test asserting they agree. A bound that holds locally and not in CI is half-wired,
    and the half that is missing is the one nobody watches."""
    wf = pathlib.Path(HERE).parent / ".github" / "workflows" / "capture-host-ci.yml"
    if not wf.exists():  # pragma: no cover - lane shipped alone
        pytest.skip("workflow not present in this checkout")
    src = open(CHECK, encoding="utf-8").read()
    local = re.search(r'PYTEST_TIMEOUT_S="\$\{PYTEST_TIMEOUT_S:-(\d+)\}"', src)
    assert local, "check.sh must define the bound as a named, overridable default"
    ci = re.findall(r"--timeout=(\d+)", wf.read_text(encoding="utf-8"))
    assert ci, "the CI pytest job must carry the bound too — it does not run check.sh"
    assert set(ci) == {local.group(1)}, f"check.sh says {local.group(1)}, CI says {sorted(set(ci))}"


def _wf_named(name):
    """One reader for every workflow this file reads, so a leg and a job resolve the same file."""
    wf = pathlib.Path(HERE).parent / ".github" / "workflows" / name
    if not wf.exists():  # pragma: no cover - lane shipped alone
        pytest.skip("workflow not present in this checkout")
    return wf.read_text(encoding="utf-8")


def _wf_text(leg=None):
    """The workflow a leg's CI step lives in — this lane's own, unless `CI_WORKFLOW` names another."""
    return _wf_named(CI_WORKFLOW.get(leg, "capture-host-ci.yml"))


def _wf_line(prefix):
    """The CI job's OWN shell line, to be RUN rather than re-implemented here. A test that re-writes
    the extraction it is checking agrees with itself, never with the job."""
    m = re.search(rf"^\s*({re.escape(prefix)}=\$\(.*)$", _wf_text(), re.M)
    assert m, f"the mypy job no longer assigns {prefix} — this test cannot mean anything"
    return m.group(1).strip()


def _fn_body(name):
    src = open(CHECK, encoding="utf-8").read()
    m = re.search(rf"^{re.escape(name)}\(\) \{{\n(.*?)^\}}$", src, re.M | re.S)
    assert m, f"check.sh no longer defines {name}() — this test cannot mean anything"
    return m.group(1)


def test_EVERY_STATE_THE_MEASURING_LEG_CAN_SET_IS_NAMED_BY_THE_CONVICTING_LEG():
    """The two legs are separate on purpose, and separation is what lets them drift: a state added to
    `mypy_advisory` and not to `mypy_ratchet` would fall to the `*)` arm. That arm fails closed, which
    is correct and also silent about WHY — it reports "recorded no state" for a state that was recorded
    perfectly well. So the parity is asserted here, where the answer is a list of names rather than a
    run: the fallback is the net, not the design."""
    measured = set(re.findall(r'ADVISORY_STATE="([A-Z_]+)"', _fn_body("mypy_advisory")))
    measured.add("NOT_INSTALLED")  # set beside the `import mypy` probe, not inside the leg
    assert len(measured) >= 5, f"only {sorted(measured)} — the leg's states are no longer readable here"
    labels = set(re.findall(r"^\s*([A-Z_|\s]+?)\)", _fn_body("mypy_ratchet"), re.M))
    named = {tok.strip() for lab in labels for tok in lab.split("|")}
    assert measured <= named, f"states the ratchet does not name: {sorted(measured - named)}"
    assert named <= measured, f"the ratchet names states nothing can set: {sorted(named - measured)}"


def test_the_CI_RATCHET_READS_THE_NUMBER_check_sh_ENFORCES():
    """TWO invocations, ONE number — the sibling of `test_the_bound_agrees_with_the_one_CI_runs`, and
    this one is not hypothetical. 🔴 The job used to extract its baseline with
    `grep -oE 'baseline [0-9]+.*'`, which matches PROSE as readily as a constant, and the file's first
    such match is a COMMENT quoting the historical "baseline 99, 2026-09-13". Measured on #3715's own
    job log: `mypy errors: 1   baseline here: 99   on origin/main: 99   delta: -98` → `ratchet ok
    (1 <= 99)`, conclusion SUCCESS, on a tree whose recorded baseline was 0. The job permitted 99
    errors while reporting that the ratchet held, for six weeks, over the number it names in its own
    header as having one home.

    So this test RUNS the job's line and compares the VALUE, never the shape: a grep for the anchored
    pattern would have passed the day the job read 99, because the pattern was in the file — in the
    tests."""
    line = _wf_line("BASE")
    p = subprocess.run(
        ["bash", "-uo", "pipefail", "-c", f'{line}\nprintf "%s" "$BASE"'],
        cwd=HERE,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert p.returncode == 0, p.stdout + p.stderr
    assert p.stdout == str(_baseline()), (
        f"the CI job extracts {p.stdout!r} and check.sh enforces {_baseline()} — "
        "the ratchet would bound a number nothing enforces"
    )


def test_THE_RAISE_DECLARATION_WINDOW_DOES_NOT_ITSELF_DECLARE_A_RAISE():
    """A raise is allowed only with a declared reason beside the constant, and the job tests for the
    marker with a glob over that window. Prose that SPELLS the marker inside the window is therefore
    indistinguishable from a declaration that USES it — an instruction sitting there would make every
    future raise read as declared, which is the detector-wider-than-the-defect family. Both halves are
    read from the job itself, so neither can drift away from the other."""
    m = re.search(r"\*(baseline-[a-z]+:)\*\)", _wf_text())
    assert m, "the mypy job no longer globs for a declaration marker"
    marker = m.group(1)
    line = _wf_line("LINE")
    p = subprocess.run(
        ["bash", "-uo", "pipefail", "-c", f'{line}\nprintf "%s" "$LINE"'],
        cwd=HERE,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert p.returncode == 0, p.stdout + p.stderr
    assert p.stdout.strip(), "the window is empty — the job cannot read a declaration out of it"
    assert marker not in p.stdout, (
        f"{marker!r} appears in the declaration window:\n{p.stdout}\n"
        "Move the prose about it two or more lines from MYPY_BASELINE."
    )


def test_it_is_not_set_e(monkeypatch):
    """`set -e` would abort at the first failing gate and silently undo the whole point."""
    src = open(CHECK, encoding="utf-8").read()
    assert "set -uo pipefail" in src
    assert "set -euo" not in src, "set -e aborts on the first failing gate"


if sys.platform == "win32":  # pragma: no cover - the box is Linux; guard kept honest
    raise RuntimeError("capture-host is Linux-only")


def test_shutil_which_finds_the_script_dir_independent(tmp_path):
    """check.sh cds to its own directory, so it works from anywhere — a gate you can only run from one
    cwd gets run from the wrong one."""
    env, _ = _sandbox(tmp_path)
    p = subprocess.run([CHECK], cwd=str(tmp_path), env=env, capture_output=True, text=True, timeout=120)
    assert p.returncode == 0, p.stdout + p.stderr
    assert shutil.which("bash") is not None


# ── the mypy baseline, which used to live only in a label string ──────────────────────────────────
def _mypy_run(tmp_path, found, *, runtime_deps=True, line=None):
    env, _log = _sandbox(tmp_path, mypy_found=found, mypy_line=line, runtime_deps=runtime_deps)
    p = subprocess.run([CHECK], env=env, capture_output=True, text=True, timeout=120)
    return p.stdout + p.stderr


def _baseline():
    """READ THE BASELINE FROM check.sh, never restate it. These tests hardcoded 103/104 and went red
    the first time the ratchet was tightened (2026-09-13, 103 → 99) — a test that repeats a constant
    instead of reading it turns every legitimate improvement into a failure, which is the incentive
    a ratchet must not create."""
    with open(CHECK, encoding="utf-8") as fh:
        m = re.search(r"^MYPY_BASELINE=(\d+)$", fh.read(), re.M)
    assert m, "check.sh no longer declares MYPY_BASELINE — the tests below cannot mean anything"
    return int(m.group(1))


def test_A_RISEN_COUNT_IS_NAMED_AS_RISEN(tmp_path):
    """🔴 THE DEFECT THIS CLOSES. The baseline lived inside the advisory's note string, where nothing
    read it — so 'count may only go DOWN' was prose, and the count rose from 102 (2026-09-03) to 103
    three days later with every gate green throughout."""
    risen = _baseline() + 1
    out = _mypy_run(tmp_path, risen)
    assert "RISEN" in out and str(risen) in out


def test_A_COUNT_AT_THE_BASELINE_SAYS_SO_WITHOUT_ALARM(tmp_path):
    at = _baseline()
    out = _mypy_run(tmp_path, at)
    assert f"at the {at} baseline" in out
    assert "RISEN" not in out


def test_AN_IMPROVEMENT_SAYS_TO_BANK_IT(tmp_path):
    """A count below the baseline is progress that can be silently spent again unless the baseline
    moves with it — the banked-progress half of any ratchet.

    ⚠️ DERIVED FROM THE BASELINE, like the two tests above, and it was a HARDCODED 90. That is below
    99 and above 68, so the moment someone did the thing this test exists to encourage — bank the
    progress — the literal landed on the wrong side and the test exercised the RISEN path while still
    asserting BELOW. A test that reds when you follow its own advice is worse than no test: it makes
    banking look like a regression. Measured 2026-09-17 when the baseline moved 99 -> 68.

    At a baseline of 0 there is no "below" to report — and 0 is where the gate stops being advisory
    and becomes blocking, so that is a real endpoint rather than an awkward edge.
    """
    base = _baseline()
    if base == 0:
        pytest.skip("baseline is 0 — the gate is blocking and there is no improvement path to report")
    out = _mypy_run(tmp_path, base - 1)
    assert "BELOW" in out and "bank it" in out


def test_NO_SUMMARY_LINE_IS_AN_ABORT_NOT_A_CLEAN_TREE(tmp_path):
    """An aborted mypy prints no 'Found N errors'. Reporting that as zero would be the loudest
    possible lie — and it is the exact shape the brief already recorded: a bare `mypy .` aborts on
    tests/_srcscan.py and 'counts' 1, which is 101 short of the truth."""
    out = _mypy_run(tmp_path, None)
    assert "NO COUNT" in out and "aborted, not passed" in out


def test_the_CLEAN_summary_line_is_the_count_ZERO_not_an_abort(tmp_path):
    """Since MYPY_BASELINE reached 0 (#3373) a clean run prints no "Found" line at all — mypy says
    "Success: no issues found in N source files" — and the parser reported every green run as
    "NO COUNT — aborted", a false reading of a pass (measured on #3379's gate logs, 2026-10-10). The
    clean line IS the count 0; both the singular and the plural wording are mypy's own."""
    for line in ("Success: no issues found in 483 source files", "Success: no issues found in 1 source file"):
        case = tmp_path / re.sub(r"\W", "_", line)[:40]  # one sandbox per planted line
        case.mkdir()
        out = _mypy_run(case, None, line=line)
        assert "NO COUNT" not in out and "NO_COUNT" not in out, out
        assert "mypy: 0 errors" in out
        assert ("at the 0 baseline" in out) if _baseline() == 0 else ("BELOW" in out)


def test_ANY_OTHER_LINE_is_still_NO_COUNT_the_honest_refusal(tmp_path):
    """Only mypy's two summary shapes count. A line that merely resembles one — a stray "Success:"
    from another tool, a "Found" with no number, a truncated clean line — is not a count, and
    reading it as 0 would reopen the exact lie the clean-line fix closes."""
    for line in (
        "Success: everything is fine",
        "Found errors in 3 files",
        "Success: no issues found",
        "no issues found in 4 source files",
    ):
        case = tmp_path / re.sub(r"\W", "_", line)[:40]  # one sandbox per planted line
        case.mkdir()
        out = _mypy_run(case, None, line=line)
        assert "NO COUNT" in out and "aborted, not passed" in out, line


def test_A_RISEN_COUNT_NOW_FAILS_THE_RUN(tmp_path):
    """THE FLIP, and the inversion of this test is the whole of it. §P3 pre-stated the condition — mypy
    blocks at 0 — and `MYPY_BASELINE` reached 0 on 2026-10-09, so the assertion that used to read
    `returncode == 0` was reading a condition that had already been met.

    What it cost while it stood: #3715 and #3728 each raised the count above the baseline and BOTH
    merged with every gate green, because `run_advisory` records a leg's exit code and then returns 0
    whatever it read. An advisory leg cannot contribute to the verdict it sits inside."""
    env, _log = _sandbox(tmp_path, mypy_found=999)
    p = subprocess.run([CHECK], env=env, capture_output=True, text=True, timeout=120)
    out = p.stdout + p.stderr
    assert p.returncode != 0, f"a risen mypy count must FAIL the gate now:\n{out[-2000:]}"
    assert "mypy-ratchet" in out, "the failing leg must be NAMED, not merely counted"
    assert "RISEN" in out, "and the advisory leg must still report the direction it measured"


def test_THE_ADVISORY_ROW_SURVIVES_THE_FLIP_it_is_not_replaced_by_the_blocking_leg(tmp_path):
    """The measurement and the conviction are separate legs on purpose. A reader keyed on
    `advisory-state: mypy=…` — `test_the_PROSE_ANCHOR_a_downstream_reader_keys_on_is_byte_STABLE`
    pins one such reader — must still find its token when the count is risen and the run is red."""
    out = _mypy_run(tmp_path, _baseline() + 1)
    assert _state_of(out, "mypy") == "RISEN", out[-2000:]
    assert re.search(r"^\s*mypy: \d+ errors — RISEN from the", out, re.M), "the advisory PROSE is unchanged"
    assert re.search(r"mypy\s+advisory ok", out), "the advisory ROW is still printed in the summary"
    assert re.search(r"mypy-ratchet\s+FAILED", out), "and the blocking sibling is the one that fails"


def test_AN_ABORT_FAILS_THE_RUN_but_the_object_says_UNKNOWN_not_FAIL(tmp_path):
    """NO_COUNT is a refusal, and a refusal is neither a clean tree nor a finding. The run fails —
    nothing was examined, which cannot read as a pass — while `checkverdict.py` records UNKNOWN,
    because no count was measured to convict the diff with. Exit 2 is what carries the difference."""
    env, _log = _sandbox(tmp_path, mypy_found=None)  # mypy prints no summary line at all
    p = subprocess.run([CHECK], env=env, capture_output=True, text=True, timeout=120)
    out = p.stdout + p.stderr
    assert p.returncode != 0, out[-2000:]
    assert "exit 2" in out and "never measured" in out, out[-2000:]
    v = _verdict(tmp_path)
    assert v["result"]["statuses"]["mypy-ratchet"] == "UNKNOWN", v
    assert v["status"] == "UNKNOWN", "an unmeasured count is not a FAIL about the diff"


def test_A_COUNT_THAT_IS_NOT_THE_BASELINES_QUANTITY_CANNOT_CONVICT(tmp_path):
    """NOT_COMPARABLE: without the runtime requirements mypy counts a different thing (36 against 39 on
    one tree with one mypy, measured 2026-09-26). Convicting here would red every box that has not
    installed requirements.txt, over a number that does not describe it."""
    env, _log = _sandbox(tmp_path, mypy_found=_baseline() + 50, runtime_deps=False)
    p = subprocess.run([CHECK], env=env, capture_output=True, text=True, timeout=120)
    out = p.stdout + p.stderr
    assert _state_of(out, "mypy") == "NOT_COMPARABLE"
    assert p.returncode == 0, f"a count that is not the baseline's quantity must not fail the run:\n{out[-2000:]}"


def test_AN_ABSENT_mypy_IS_NOT_A_FAILING_GATE(tmp_path):
    """CLAUDE.md §🐍, the shellcheck-127 rule, applied to the leg that now blocks: an absent tool is a
    missing measurement, not a finding. The ratchet must not convict a contributor who has not
    installed requirements-dev.txt."""
    env, _log = _sandbox(tmp_path, mypy_mod=False)
    p = subprocess.run([CHECK], env=env, capture_output=True, text=True, timeout=120)
    out = p.stdout + p.stderr
    assert "ADVISORY GATE DID NOT RUN" in out, out[-2000:]
    assert _state_of(out, "mypy") == "NOT_INSTALLED"
    assert p.returncode == 0, f"an absent mypy must not fail the run:\n{out[-2000:]}"


# ── THE VERDICT IS A STATUS, NOT AN ADJECTIVE ───────────────────────────────────────────────────────
# A reader keying on the prose has NO correct option, measured 2026-09-19. Anchored to the sentence
# (`^\s*mypy: .*RISEN`) it breaks on any reflow that keeps the word but moves it — a false GREEN.
# Loosened to `grep -c RISEN` it matches `test_A_RISEN_COUNT_IS_NAMED_AS_RISEN`, which pytest prints in
# its short summary whenever that test FAILS — so the test about the token, failing, reports as the
# condition the token names. A false ALARM, self-referentially.


def _state_of(out, leg):
    """Read a leg's state off the machine-readable line, the way a downstream reader should."""
    m = re.search(r"^\s*advisory-state: (.+)$", out, re.M)
    assert m, f"no advisory-state line in output:\n{out[-800:]}"
    return dict(kv.split("=", 1) for kv in m.group(1).split())[leg]


def test_the_mypy_VERDICT_is_emitted_as_a_status_in_every_direction(tmp_path):
    """Both directions and the improvement, because a status that only appears when alarmed is the
    prose problem again: a reader cannot distinguish "not risen" from "the line moved"."""
    base = _baseline()
    # a fresh dir per run: `_sandbox` mkdirs `bin/`, so three runs cannot share one tmp_path
    # BELOW needs base > 0 — at baseline 0 there is no valid count below it (count=-1 is
    # not a mypy result), so that direction is untestable by construction, not untested.
    cases = [(+1, "RISEN"), (0, "AT_BASELINE")]
    if base > 0:
        cases.append((-1, "BELOW"))
    for delta, want in cases:
        d = tmp_path / f"run{delta}"
        d.mkdir()
        assert _state_of(_mypy_run(d, base + delta), "mypy") == want


def test_a_count_WITHOUT_the_runtime_requirements_is_NOT_COMPARABLE_in_every_direction(tmp_path):
    """Measured 2026-09-26 on one tree with one mypy: 36 errors with only requirements-dev.txt
    installed, 39 with requirements.txt (bleak, typed) too. The dev-only 36 read `BELOW — lower
    MYPY_BASELINE to bank it`, and banking it would set a baseline the fully-installed machine can
    never meet. So when `import bleak` fails the count is reported, but as a quantity that is not
    the baseline's — in EVERY direction, because a RISEN or AT_BASELINE read without the types is
    just as accidental as the BELOW one."""
    base = _baseline()
    # Deltas must yield valid non-negative counts: at baseline 0, delta=-1 would
    # fake a "-1 errors" mypy output that check.sh cannot parse (NO_COUNT, not
    # NOT_COMPARABLE). The direction under test here is the missing-deps one;
    # the count just needs to be a valid mypy result.
    deltas = (+1, 0) if base == 0 else (+1, 0, -1)
    for delta in deltas:
        d = tmp_path / f"nodeps{delta}"
        d.mkdir()
        out = _mypy_run(d, base + delta, runtime_deps=False)
        assert _state_of(out, "mypy") == "NOT_COMPARABLE", out[-600:]
        assert "NOT COMPARABLE" in out and "import bleak" in out and "requirements.txt" in out
        assert "RISEN" not in out and "BELOW" not in out  # never the direction, never the alarm
    # the positive control: the SAME below-baseline count with the requirements present still banks
    # (only when a below-baseline count exists — at baseline 0 there is none by construction)
    if base > 0:
        deps = tmp_path / "deps"
        deps.mkdir()
        assert _state_of(_mypy_run(deps, base - 1), "mypy") == "BELOW"


def test_the_at_baseline_state_does_NOT_contain_the_word_RISEN(tmp_path):
    """The collision this token had to dodge. `test_A_COUNT_AT_THE_BASELINE_SAYS_SO_WITHOUT_ALARM`
    asserts "RISEN" is absent from the WHOLE run, so a token like `NOT_RISEN` would have reded it —
    the negative assertion is the valuable half of that test and the status must not collide with it."""
    out = _mypy_run(tmp_path, _baseline())
    assert "RISEN" not in out


def test_the_status_token_is_UNFORGEABLE_BY_A_TEST_NAME(tmp_path):
    """Why `key=value` rather than a bare word, and it is structural rather than stylistic: `=` cannot
    occur in a Python identifier, so `mypy=RISEN` cannot appear in a test name however that test is
    worded. The false-alarm mode above is excluded by construction, not by care."""
    import keyword

    assert not any(c == "=" for c in "mypy_RISEN")  # an identifier can carry the WORD...
    assert "=" in "mypy=RISEN"  # ...but never the TOKEN
    assert not keyword.iskeyword("mypy")  # (sanity: the leg name is a plain name)
    out = _mypy_run(tmp_path, _baseline())
    assert "mypy=RISEN" not in out, "a non-risen run must not carry the risen token anywhere"


def test_EVERY_advisory_leg_gets_a_state_not_just_mypy(tmp_path):
    """Every leg is NAMED and carries a non-empty state token.

    🔴 THIS ASSERTED `format == "EMPTY_SCOPE"` UNTIL 2026-09-19, WHICH MADE IT A TEST OF THE BRANCH
    RATHER THAN OF THE CODE. The `format` leg is diff-scoped — `git diff --name-only origin/main...HEAD
    -- '*.py'` — so its scope is empty only when the branch has no Python commits. I wrote it on a
    docs-shaped branch, saw `EMPTY_SCOPE` and pinned it; the next person to touch a `.py` file gets `OK`
    and a red test. Found by Wren; reproduced here — same tree, same code, one Python commit flips it.
    The sharpest case was a worktree byte-identical to `main` that still failed, because the leg keys on
    the DIFF and not on the content. CI merged through it green, so the check that failed locally was
    not failing in the lane that gates.

    ⚠️ AND THE OBVIOUS FIX IS VACUOUS — measured, not assumed. "Assert the value is in the declared
    vocabulary" cannot work here, because the only declaration IS the emission sites. I built exactly
    that (derive the set from `check.sh`, then check membership), mutated `AT_BASELINE` to `WOBBLE`, and
    the test still passed: `WOBBLE` became "declared" the moment it was emitted. A vocabulary check
    needs a declaration SEPARATE from the emitter, which this script does not have and which would be a
    hand-maintained duplicate if bolted on.

    So this asserts what the name promises and nothing it cannot back: both legs appear, and each value
    is a non-empty uppercase token. Falsifiable — dropping a leg or emitting an empty state both red it
    — and independent of the branch's shape, which is the property that was missing. A fallthrough to
    `UNSPECIFIED` stays visible as a value rather than silently absent."""
    m = re.search(r"^\s*advisory-state: (.+)$", _mypy_run(tmp_path, _baseline()), re.M)
    assert m, "no advisory-state line at all"
    states = dict(kv.split("=", 1) for kv in m.group(1).split())
    # `format` LEFT the advisory set on 2026-10-05 (owner: "Add formatter.") — it is blocking now, so
    # the set shrank to mypy alone. `devfloors` JOINED it on 2026-10-19 (the declared-floor comparison
    # that `tests/test_dev_requirements.py` could not make, because it compares names), and the set
    # equality is what required this line to move — which is the mechanism this test exists for: a new
    # advisory leg cannot reach the printout without being declared here.
    assert set(states) == {"mypy", "devfloors"}, f"a leg is missing a state: {states}"
    for leg, st in states.items():
        assert re.fullmatch(r"[A-Z][A-Z_]*", st), f"{leg}={st!r} is not a state token"
    # ⚠️ KEPT FROM THE ORIGINAL, and I deleted it once while rewriting this test — restored after a
    # mutation caught it. `UNSPECIFIED` is the printf fallthrough for a leg whose `adv_states` entry is
    # missing, and it is UPPERCASE, so the token-shape check above accepts it happily. Dropping a leg's
    # state desynchronises the parallel arrays and surfaces HERE and nowhere else: not as an absent key
    # (the loop iterates `adv_names`), not as a bad shape. This is the assertion that makes the test's
    # own name true.
    assert "UNSPECIFIED" not in states.values(), f"a leg fell through to UNSPECIFIED: {states}"


def _run_advisory_state(rc, leg_body=""):
    """Exercise `run_advisory`'s DEFAULT directly, because the sandbox cannot: `format` reaches its
    EMPTY_SCOPE branch there and never calls the function, so a test that only inspects the sandbox's
    state line is VACUOUS for the rc-derived default — proven by mutation, it survived removal of the
    default entirely.

    The leg is a shell FUNCTION, and that is the mechanism rather than a convenience: `run_advisory`
    clears `ADVISORY_STATE` on entry, so only a callee running in the SAME shell can set it. That is
    exactly why `mypy_advisory` is a function while the `format` leg is `"$PY" -m ruff ...` — an external
    process cannot reach the variable, so it takes the rc-derived default. My first harness set the
    variable before the call and it was wiped: the failure caught my model of the seam, not the seam."""
    src = pathlib.Path(CHECK).read_text()
    body = src[src.index("run_advisory() {") :]
    body = body[: body.index("\n}\n") + 3]
    script = (
        "adv_names=(); adv_codes=(); adv_notes=(); adv_states=()\n"
        + body
        + f"leg() {{ {leg_body}return {rc}; }}\n"
        + "run_advisory lbl note leg >/dev/null 2>&1\n"
        + 'printf "%s" "${adv_states[0]}"\n'
    )
    return subprocess.run(["bash", "-c", script], capture_output=True, text=True, timeout=30).stdout.strip()


def test_a_leg_that_sets_no_state_still_gets_one_from_its_exit_code():
    """So a future advisory is covered without knowing the seam exists. `ADVISORY_STATE` is the override,
    exactly as `ADVISORY_NOTE` already is; absent it, the exit code decides."""
    assert _run_advisory_state(0) == "OK"
    assert _run_advisory_state(3) == "ISSUES"


def test_a_leg_that_KNOWS_its_direction_overrides_the_exit_code():
    """mypy's whole point: its exit code is 1 in BOTH the risen and the at-baseline case, so the derived
    default would be `ISSUES` either way and carry no direction at all. The override is what lets a leg
    that reports a DIRECTION say which one, rather than only pass/fail."""
    assert _run_advisory_state(1, "ADVISORY_STATE=AT_BASELINE; ") == "AT_BASELINE"
    assert _run_advisory_state(1, "ADVISORY_STATE=RISEN; ") == "RISEN"


def test_the_PROSE_ANCHOR_a_downstream_reader_keys_on_is_byte_STABLE(tmp_path):
    """⚠️ THE HAZARD THIS UNIT COULD HAVE INTRODUCED, pinned so it cannot.

    A peer's handoff predicate is `^\\s*mypy: .*RISEN` — anchored to the sentence's exact prefix and
    leading whitespace. Folding a status INTO that line, or reflowing it to make room for one, would
    have kept the word, passed `test_A_RISEN_COUNT_IS_NAMED_AS_RISEN` (which only needs it SOMEWHERE),
    and silently returned 0 for that reader: a false GREEN, introduced by the fix for the very problem.

    So the status went on its own line and this asserts the old anchor still resolves. Both directions —
    a predicate verified only on the alarmed case proves it fires, not that it discriminates."""
    base = _baseline()
    anchor = r"^\s*mypy: .*RISEN"
    for sub, count, delta in (("risen", 1, +1), ("clean", 0, 0)):
        d = tmp_path / sub
        d.mkdir()
        out = _mypy_run(d, base + delta)
        assert len(re.findall(anchor, out, re.M)) == count, f"{sub}: the anchor moved"


# ── THE OBJECT (VERDICT-CONTRACT §3d): check.sh writes one tepna.verdict/1 beside .mypy-latest.txt ────
def _verdict(tmp_path):
    with open(tmp_path / "check-verdict.json", encoding="utf-8") as fh:
        return json.load(fh)


def test_a_green_run_writes_the_object_over_EVERY_blocking_child_and_it_reads_PASS(tmp_path):
    """THE RESIDUE 2026-10-12-find-unwired-has-not-adopted-the-verdict-schema-so-check-sh-can-never-read-
    pass. All five children exit 0 and the object read UNKNOWN anyway, because `unwired` was the last child
    of ours that published no object — so a downstream reader keying on `status` could not tell a green
    gate from a broken one. It now reads PASS, and `unwired` is read from ITS OWN object."""
    p, _ = _run(tmp_path)
    assert p.returncode == 0, "the shell's verdict is unchanged — §3d: the exit code STAYS"
    v = _verdict(tmp_path)
    assert v["schema"] == "tepna.verdict/1" and v["gate"] == "capture-host-check"
    assert v["status"] == "PASS" and v["reason"] is None, v
    assert v["result"]["statuses"] == {
        "ruff": "PASS",
        "format": "PASS",
        "shellcheck": "PASS",
        "pytest": "PASS",
        "unwired": "PASS",
        "mypy-ratchet": "PASS",
        "covscope": "PASS",
        "adoption": "PASS",
        "astgrep": "PASS",
    }
    assert v["result"]["unknown"] == 0 and v["result"]["notRun"] == 0 and v["result"]["fail"] == 0
    # 4 → 5 children with `format` blocking (2026-10-05), 6 with `mypy-ratchet` and 7 with `covscope`
    # (both 2026-10-20, landed from separate PRs — this count is what the two conflicted on), 8 with
    # `adoption` (2026-11-05), 9 with `astgrep` (2026-12-26). The population is the BLOCKING set, so this equality is the one that
    # would have caught a leg added to the printout and not to the object. The name no longer carries
    # the number: it went stale twice while the assertion below stayed right.
    assert v["population"] == {"checked": 9, "eligible": 9, "excluded": 0}
    # AT_BASELINE, from the sandbox's clean count. It read NO_COUNT until 2026-10-20, when the default
    # stopped scripting an abort — see `_sandbox`.
    assert v["result"]["advisory"]["mypy"] == "AT_BASELINE"
    assert "verdict: PASS" in p.stdout


@pytest.mark.parametrize(
    "kind, rc, want",
    [
        ("NONE", 0, "UNKNOWN"),  # exit 0 and NO object: an adopted tool that wrote nothing decided nothing
        ("WRONG_GATE", 0, "UNKNOWN"),  # an object about some other gate is not unwired's
        ("PASS", 1, "UNKNOWN"),  # a PASS object beside a non-zero exit contradicts itself
        ("FAIL", 1, "FAIL"),  # its own FAIL object, and the run is FAIL naming it
    ],
)
def test_unwired_is_read_from_ITS_OWN_object_never_from_the_exit_code_alone(tmp_path, kind, rc, want):
    p, _ = _run(tmp_path, unwired_rc=rc, unwired_object=kind)
    v = _verdict(tmp_path)
    assert v["result"]["statuses"]["unwired"] == want, v
    assert v["status"] == want, v
    assert p.returncode == (1 if rc else 0), "§3d: the exit code STAYS the shell's verdict"


def test_a_STALE_unwired_object_from_an_earlier_run_is_never_read_as_this_runs(tmp_path):
    """check.sh removes the object before the child runs. Plant a PASS object where the child will write,
    let the child write NOTHING: a script that did not clear the file would read the planted PASS."""
    env, _ = _sandbox(tmp_path, unwired_object="NONE")
    stale = tmp_path / "unwired-verdict.json"
    import verdict as VD

    VD.write(
        str(stale),
        VD.make(
            gate="find-unwired",
            status="PASS",
            population={"checked": 3, "eligible": 3, "excluded": 0},
            criterion={"name": "x", "threshold": 0, "unit": "findings", "direction": "eq"},
            result={"unexplained": 0},
            evidence=["capture-host/tools/find_unwired.py"],
            reason=None,
            tool="capture-host/tools/find_unwired.py",
        ),
    )  # a VALID PASS object: a script that failed to clear it would read this and call unwired green
    subprocess.run([CHECK], env=env, capture_output=True, text=True, timeout=120)
    assert not stale.exists(), "check.sh did not clear the previous run's unwired object"
    assert _verdict(tmp_path)["result"]["statuses"]["unwired"] == "UNKNOWN"


@pytest.mark.parametrize(
    "kind, rc, want",
    [
        ("NONE", 0, "UNKNOWN"),  # exit 0 and NO object: an adopted tool that wrote nothing decided nothing
        ("WRONG_GATE", 0, "UNKNOWN"),  # an object about some other gate is not covscope's
        ("PASS", 1, "UNKNOWN"),  # a PASS object beside a non-zero exit contradicts itself
        ("FAIL", 1, "FAIL"),  # its own FAIL object, and the run is FAIL naming it
        # EXIT 2 IS COVSCOPE'S OWN REFUSAL CODE (it cannot read the coverage data, so it decided
        # nothing). The object carries that as UNKNOWN, and the run must read the object rather than
        # treat a third exit code as a failing gate or — worse — as one more non-zero to ignore.
        ("UNKNOWN", 2, "UNKNOWN"),
    ],
)
def test_covscope_is_read_from_ITS_OWN_object_never_from_the_exit_code_alone(tmp_path, kind, rc, want):
    p, _ = _run(tmp_path, covscope_rc=rc, covscope_object=kind)
    v = _verdict(tmp_path)
    assert v["result"]["statuses"]["covscope"] == want, v
    assert v["status"] == want, v
    assert p.returncode == (1 if rc else 0), "§3d: the exit code STAYS the shell's verdict"


def test_a_STALE_covscope_object_from_an_earlier_run_is_never_read_as_this_runs(tmp_path):
    """The unwired twin, for the child added 2026-10-20: check.sh removes the object before the child
    runs. Plant a valid PASS where the child will write and let the child write NOTHING — a script that
    did not clear the file would report a coverage-scope pass nobody measured this run."""
    env, _ = _sandbox(tmp_path, covscope_object="NONE")
    stale = tmp_path / "covscope-verdict.json"
    import verdict as VD

    VD.write(
        str(stale),
        VD.make(
            gate="capture-host-coverage-scope",
            status="PASS",
            population={"checked": 14, "eligible": 14, "excluded": 0},
            criterion={
                "name": "tools_absent_from_the_coverage_report_without_a_pin",
                "threshold": 0,
                "unit": "files",
                "direction": "lte",
            },
            result={"findings": 0},
            evidence=["capture-host/tools/covscope.py"],
            reason=None,
            tool="capture-host/tools/covscope.py",
        ),
    )
    subprocess.run([CHECK], env=env, capture_output=True, text=True, timeout=120)
    assert not stale.exists(), "check.sh did not clear the previous run's covscope object"
    assert _verdict(tmp_path)["result"]["statuses"]["covscope"] == "UNKNOWN"


def test_a_failing_child_is_a_FAIL_object_naming_it_and_the_exit_code_stays(tmp_path):
    p, _ = _run(tmp_path, pytest_rc=1)
    assert p.returncode == 1, "§3d: the exit code STAYS the shell's verdict"
    v = _verdict(tmp_path)
    assert v["status"] == "FAIL" and v["result"]["firstFailure"] == "pytest" and "pytest" in v["reason"]
    assert v["result"]["exitCodes"]["pytest"] == 1


def test_a_MISSING_TOOL_is_NOT_RUN_for_that_child_and_leaves_the_run_UNKNOWN_never_FAIL(tmp_path):
    """CLAUDE.md §🐍: exit 127 is a missing TOOL, not a failing gate — and §3d: an unplanned exclusion
    is never a PASS over the children that ran."""
    _run(tmp_path, shellcheck_rc=127)
    v = _verdict(tmp_path)
    assert v["status"] == "UNKNOWN" and v["result"]["statuses"]["shellcheck"] == "NOT_RUN"
    # 4 → 5 eligible with `format` blocking (2026-10-05), 6 with `mypy-ratchet`, 7 with `covscope`
    # (both 2026-10-20) 8 with `adoption` and 9 with `astgrep`; one tool absent still excludes exactly one.
    assert v["population"] == {"checked": 8, "eligible": 9, "excluded": 1}
    assert "not installed" in v["reason"]


def test_the_object_is_validated_by_verdict_js_the_contract_s_own_validator(tmp_path):
    from test_verdict import js_validate

    _run(tmp_path, ruff_rc=1)
    r = js_validate(_verdict(tmp_path))
    assert r["ok"], r["errors"]


def test_every_path_check_sh_writes_is_redirectable():
    """The sandbox relies on both files being overridable; a default that crept back would make eight
    concurrent sandboxes share one file again (the 2026-09-22 race)."""
    code = open(CHECK, encoding="utf-8").read()
    for var in ("MYPY_OUT", "CHECK_VERDICT_OUT", "UNWIRED_VERDICT_OUT"):
        assert f"${{{var}:-" in code, f"{var} is no longer an override — sandboxes would share the checkout's file"


# ── THE PREFLIGHT ────────────────────────────────────────────────────────────────────────────────────
# Measured twice in one day, from two different worktrees (2026-10-18 `wt-mut63-osp`, 2026-10-19
# `wt-nqcframe-hrn`): a `git worktree` has no `.venv`, `PY` falls back to a bare `python3`, and the run
# reports `3 gate(s) failed` with a FAIL verdict naming ruff — about a diff nothing examined. The remedy
# was in the script's header both times, so these pin it in the SCRIPT.


def test_an_interpreter_without_ruff_is_REFUSED_before_any_gate_runs(tmp_path):
    """The defect, in the direction that misreports worst: `$PY -m ruff` with no ruff exits 1, and that
    is also ruff's "violations found" code, so the verdict blames the diff. Nothing may run."""
    p, ran = _run(tmp_path, ruff_mod=False)
    assert p.returncode == 2, p.stdout + p.stderr
    assert ran == [], f"a refusal that still ran gates is not a refusal: {ran}"
    out = p.stdout + p.stderr
    assert "REFUSED" in out and "ruff" in out, out[-2000:]
    assert "PYTHON=" in out, "it must name the remedy, not merely the fault"


def test_an_interpreter_without_pytest_cov_is_REFUSED_so_the_floor_is_never_silently_skipped(tmp_path):
    """The other half: `--cov` with no pytest-cov is exit 4, and the 100 % floor goes unevaluated —
    CLAUDE.md §🐍's "a pytest line without --cov does not evaluate the floor at all"."""
    p, ran = _run(tmp_path, cov_plugin=False)
    assert p.returncode == 2, p.stdout + p.stderr
    assert ran == [], ran
    assert "pytest-cov" in p.stdout + p.stderr


def test_the_refusal_names_EVERY_missing_tool_not_just_the_first(tmp_path):
    """Same reason the gate runs all five children: fix one, re-run, discover the second."""
    p, _ = _run(tmp_path, ruff_mod=False, cov_plugin=False)
    out = p.stdout + p.stderr
    assert "ruff pytest-cov" in out, out[-2000:]


def test_the_refusal_writes_a_NOT_RUN_object_so_no_reader_sees_a_STALE_pass(tmp_path):
    """The object is the API (§🧾). A refusal that writes nothing leaves the PREVIOUS run's object on
    disk, and a reader keying on it reads a PASS over a tree nobody examined."""
    env, _ = _sandbox(tmp_path, ruff_mod=False)
    out_path = pathlib.Path(env["CHECK_VERDICT_OUT"])
    out_path.write_text(json.dumps({"schema": "tepna.verdict/1", "gate": "capture-host-check", "status": "PASS"}))
    p = subprocess.run([CHECK], env=env, capture_output=True, text=True, timeout=120)
    assert p.returncode == 2, p.stdout + p.stderr
    obj = json.loads(out_path.read_text())
    assert obj["status"] == "NOT_RUN", f"a refusal must overwrite the stale PASS: {obj['status']}"
    assert obj["population"] == {"checked": 0, "eligible": 6, "excluded": 6}
    assert obj["result"] is None
    assert "ruff" in obj["reason"] and "nothing was examined" in obj["reason"]


def test_a_COMPLETE_interpreter_is_not_refused(tmp_path):
    """The control. The probes are the only thing standing between a working box and a refusal, so a
    green sandbox must still run all four blocking gates."""
    p, ran = _run(tmp_path)
    assert p.returncode == 0, p.stdout + p.stderr
    assert set(ran) == {"ruff", "format", "shellcheck", "pytest", "adoption", "astgrep"}, ran
    assert "REFUSED" not in p.stdout + p.stderr


# ── THE INTERPRETER: one resolution for every worktree (CI-2) ─────────────────────────────────────
# The preflight above refuses an interpreter without the gate's own tools, which is honest and leaves
# the operator to find one by hand. 27 of the rig's 28 trees are worktrees, and a worktree carries no
# `.venv`, so the hand was the common case rather than the exception. `--resolve-interpreter` takes a
# tree and a primary root, so every candidate is scriptable without a real checkout.


def _resolve(tmp_path, tree, primary=None, **env_over):
    env = dict(os.environ)
    env.pop("PYTHON", None)
    env.pop("DEX_PYTHON", None)
    env.update({k: str(v) for k, v in env_over.items()})
    args = [CHECK, "--resolve-interpreter", str(tree)]
    if primary is not None:
        args.append(str(primary))
    p = subprocess.run(args, env=env, capture_output=True, text=True, timeout=60)
    assert p.returncode == 0, p.stdout + p.stderr
    chosen = re.search(r"^interpreter: (.*)$", p.stdout, re.M).group(1)
    return chosen, p.stdout


def _fake_venv(root, name="capture-host"):
    """An EXECUTABLE file at the venv path. The resolver tests `-x`, never that it is an interpreter —
    a resolver that ran each candidate would run three unknown binaries to pick one."""
    d = pathlib.Path(root) / name / ".venv" / "bin" if name else pathlib.Path(root) / ".venv" / "bin"
    d.mkdir(parents=True, exist_ok=True)
    _write_exec(str(d / "python"), "#!/bin/sh\nexit 0\n")
    return d / "python"


def test_the_tree_s_OWN_venv_wins_over_every_derivation(tmp_path):
    """Candidate 1. A tree that carries a venv is judged by its own version of the tools."""
    tree = tmp_path / "tree"
    tree.mkdir()
    mine = _fake_venv(tree, name="")
    other = _fake_venv(tmp_path / "primary")
    chosen, out = _resolve(tmp_path, tree, tmp_path / "primary")
    assert chosen == str(mine), out
    assert str(other) not in out, "the primary was read even though this tree answered"


def test_DEX_PYTHON_is_read_when_the_tree_carries_no_venv(tmp_path):
    """Candidate 3, the named override. Same shape as $DEX_BIOME on the JS side."""
    tree = tmp_path / "tree"
    tree.mkdir()
    named = _fake_venv(tmp_path / "named", name="")
    chosen, out = _resolve(tmp_path, tree, tmp_path / "primary", DEX_PYTHON=str(named))
    assert chosen == str(named), out


def test_a_WORKTREE_reaches_the_PRIMARY_checkout_s_venv_with_no_env_var(tmp_path):
    """🔴 THE DEFECT CI-2 CLOSES. This is the state of 27 of the rig's 28 trees: no `.venv`, no
    override, and before this the interpreter was `python3`, which carries none of the gate's tools."""
    tree = tmp_path / "wt-something-hrn"
    tree.mkdir()
    primary = tmp_path / "primary"
    pinned = _fake_venv(primary)
    chosen, out = _resolve(tmp_path, tree, primary)
    assert chosen == str(pinned), out
    assert "python3" not in chosen


def test_an_UNRESOLVED_search_falls_back_to_python3_and_says_what_it_read(tmp_path):
    """∅ — the resolver never invents a path. With no candidate executable the answer is the PATH
    interpreter, and the preflight refuses it; the searched list is what makes that checkable."""
    tree = tmp_path / "tree"
    tree.mkdir()
    chosen, out = _resolve(tmp_path, tree, tmp_path / "nowhere")
    assert chosen == "python3", out
    assert str(tree / ".venv" / "bin" / "python") in out and "(absent)" in out
    assert str(tmp_path / "nowhere" / "capture-host" / ".venv" / "bin" / "python") in out


def test_a_NON_EXECUTABLE_venv_path_is_absent_not_chosen(tmp_path):
    """A file at the path is not an interpreter. `-x`, never `-e`: a venv half-created by an
    interrupted `python -m venv` leaves the file and no exec bit."""
    tree = tmp_path / "tree"
    bins = tree / ".venv" / "bin"
    bins.mkdir(parents=True)
    (bins / "python").write_text("not executable")
    chosen, out = _resolve(tmp_path, tree, tmp_path / "nowhere")
    assert chosen == "python3", out
    assert "(absent)" in out


def test_PYTHON_handed_in_SKIPS_the_search_entirely(tmp_path):
    """Candidate 0. The explicit hand wins, and the search must not run — reading three paths to
    discard them is how a derivation quietly overrides an operator."""
    env = dict(os.environ)
    env["PYTHON"] = "/usr/bin/python3"
    p = subprocess.run([CHECK, "--resolve-interpreter"], env=env, capture_output=True, text=True, timeout=60)
    assert p.returncode == 0, p.stdout + p.stderr
    assert "interpreter: /usr/bin/python3" in p.stdout
    assert "PYTHON was handed in" in p.stdout


def test_the_probe_runs_NO_GATE(tmp_path):
    """The flag exists for the tests and for an operator reading a refusal. A probe that ran a gate
    would be an eleven-minute question."""
    env, log = _sandbox(tmp_path)
    p = subprocess.run([CHECK, "--resolve-interpreter"], env=env, capture_output=True, text=True, timeout=60)
    assert p.returncode == 0, p.stdout + p.stderr
    assert not log.exists() or log.read_text().strip() == "", log.read_text()


def test_the_REFUSAL_names_every_candidate_it_read(tmp_path):
    """The refusal used to print one hardcoded suggestion under $HOME. An operator could not tell
    whether the resolver had looked at the primary checkout at all."""
    env, _ = _sandbox(tmp_path, ruff_mod=False)
    env["DEX_PYTHON"] = env.pop("PYTHON")  # the same stub, reached by the named override
    # A tree with no `.venv` of its own. The mutation job links one into the real tree, and that one
    # comes before the override, so the search ends there and never reads the stub.
    tree = tmp_path / "tree"
    tree.mkdir()
    for name in ("check.sh", "checkverdict.py"):
        (tree / name).symlink_to(os.path.join(HERE, name))
    p = subprocess.run([str(tree / "check.sh")], env=env, capture_output=True, text=True, timeout=120)
    assert p.returncode == 2, p.stdout + p.stderr
    assert "candidates read:" in p.stdout
    assert env["DEX_PYTHON"] in p.stdout, "the refusal hid the candidate it chose"
    assert "← chosen" in p.stdout


# ── CI PARITY: every blocking leg of check.sh has a step in the workflow ───────────────────────────
# CI does not run check.sh — it replicates each leg as its own step, and the pytest step's own note
# says why the bound is therefore written twice. What nothing watched is the SET. `run_gate` is the one
# way a blocking leg enters the aggregate, so a leg added locally is a leg CI never gains, and the
# direction of that gap is the harmful one: the contributor's box reds and main stays green.
# 🔴 MEASURED 2026-11-01 — `covscope` had been a blocking leg since #3788 (2026-10-20) and ran in no CI
# job at all. Residue `2026-11-01-a-blocking-check-sh-leg-ran-in-no-ci-job`.
# The population is read from the CALLS and never from the prose: every `run_gate` call in check.sh
# sits at statement position, so `^run_gate "…"` cannot reach a comment or this file's own words. A
# reader that derives its population from source text otherwise ends up reading its own documentation.
CI_EVIDENCE = {
    "ruff": r"^\s*run: ruff check \.\s*$",
    "format": r"^\s*run: ruff format --check \.\s*$",
    "shellcheck": r"^\s*run: shellcheck --severity=style ",
    "pytest": r"^\s*run: pytest -q .*--cov-fail-under=100",
    "unwired": r"^\s*run: python tools/find_unwired\.py --check",
    "covscope": r"^\s*run: python tools/covscope\.py --check",
    # The ratchet is replicated INLINE in the `test` job's 3.14 leg rather than called, so its
    # evidence is the invocation inside that job's script. It rode a job named `mypy (advisory
    # ratchet)` until 2026-11-14, where PRESENT IN THE WORKFLOW WAS NOT PRESENT IN A REQUIRED
    # CONTEXT — residue `2026-10-20-the-mypy-ratchet-job-is-not-a-required-context`. The step moved
    # into a required job instead of waiting on the ruleset, the way `find_unwired` and `covscope`
    # each did before it.
    "mypy-ratchet": r"^\s*python -m mypy --ignore-missing-imports",
    # The adoption slice's CI home is the NODE lane's WHOLE-registry run, which strictly contains it:
    # CI reads all 326 producers where this leg reads the 97 in this lane. So the drift this test
    # guards cannot happen here in the harmful direction, and a second job to read a subset of a gate
    # CI already runs would buy nothing. It is declared, in the workflow that runs it.
    "adoption": r"^\s*run: node tools/verdict-adoption\.mjs --check\s*$",
    # The house rules have one home in CI, the job that runs each local-only step.
    "astgrep": r"^\s*run: npm run -s verify:astgrep\s*$",
}
# The exception, named per leg rather than globbed over every workflow: a pattern searched in every
# file would let any workflow satisfy any leg, which is a weaker claim than each of the seven above.
CI_WORKFLOW = {"adoption": "tests.yml", "astgrep": "local-steps.yml"}
# Every pattern anchors on a `run:` line or on a shell line inside one, so the workflow's prose cannot
# satisfy it. The file names `ruff`, `pytest` and `check.sh` dozens of times in comments.


def _legs(src):
    return re.findall(r'^run_gate "([a-z-]+)"', src, re.M)


def _ci_gap(legs, evidence, text_for):
    """ONE classifier, read twice — over the real legs and over a plant — so a control cannot drift
    away from the check it is controlling."""
    return {
        "undeclared": [leg for leg in legs if leg not in evidence],
        "unused": [name for name in evidence if name not in legs],
        "absent": [name for name, pat in evidence.items() if re.search(pat, text_for(name), re.M) is None],
    }


def test_EVERY_BLOCKING_LEG_OF_check_sh_HAS_A_STEP_IN_CI():
    """THREE ways the two sides drift, and the one that bit is the first: a leg with no declared CI
    home. `unused` catches the map outliving a leg, `absent` catches a step renamed or deleted under a
    declaration that still reads live."""
    legs = _legs(open(CHECK, encoding="utf-8").read())
    assert len(legs) >= 8, f"only {legs} — the legs are no longer readable here, so nothing below means anything"
    real = _ci_gap(legs, CI_EVIDENCE, _wf_text)
    assert real["undeclared"] == [], f"blocking leg(s) with no declared CI step: {real['undeclared']}"
    assert real["unused"] == [], f"declared CI step(s) for no blocking leg: {real['unused']}"
    assert real["absent"] == [], f"declared CI step(s) the workflow no longer runs: {real['absent']}"
    plant = _ci_gap(
        ["ruff", "plantleg"],
        {"ruff": CI_EVIDENCE["ruff"], "plantdeclared": r"^\s*run: no-such-step-exists\b"},
        _wf_text,
    )
    assert plant == {
        "undeclared": ["plantleg"],
        "unused": ["plantdeclared"],
        "absent": ["plantdeclared"],
    }, f"CONTROL: the classifier no longer names a planted gap: {plant}"


# ── CI PARITY, SECOND DIMENSION: the JOB a step sits in has to hold the merge ──────────────────────
# The test above reads a workflow as ONE TEXT. It proves a step exists and says nothing about where,
# and a workflow holds several jobs of which only some hold a merge. `mypy (advisory ratchet)` WAS
# the measured case: the step was present, the job was advisory, and a red there informed a reviewer
# while the merge proceeded (residue `2026-10-20-the-mypy-ratchet-job-is-not-a-required-context`).
# That job is gone since 2026-11-14, when the ratchet moved onto the `test` job's 3.14 leg, so all
# nine legs now hold the merge by PLACEMENT. That is when this dimension stops looking obvious and
# starts being the only thing that would notice one step moving back out.
# So each leg names the JOB that must carry its evidence, and each job states WHY it holds a merge.
#
# A job holds a merge two ways, and the second one is why `adoption` is protected at all:
#   publishes      — the job's own check name sits in the required set.
#   aggregated-by  — a required job `needs:` it and compares its result, so a red or a skip reds the
#                    required one. `tests.yml`'s `test` job is that aggregator, which is how the
#                    `shard-union + build + provenance` job holds a merge without being required.
#   not-required   — it holds no merge, and the declaration must cite an OPEN residue row.
#
# A THIRD READING, and `tests.yml` carries the case: a green a job reports WHATEVER HAPPENED holds no
# merge either. Measured 2026-10-25 (board #1215, memory `a-reporting-check-is-not-a-gating-check`):
# one mutation lane sets `continue-on-error` on purpose, which is why its twin is the required one.
# The scope matters — that workflow's `static` job runs an informational `verify-fixtures` step with
# `continue-on-error: true` BESIDE the adoption step this lane depends on. So a soft neighbour says
# nothing about a leg, and only the leg's OWN step, or the job itself, voids the hold.
REQUIRED_CONTEXTS = frozenset(
    {
        "test",
        "no-network",
        "typecheck",
        "biome",
        "test (py3.12)",
        "test (py3.13)",
        "test (py3.14)",
        "browser-gates",
        "stale-file",
        "mutation (diff-scoped)",
        "secret-scan",
        "local-steps",
    }
)
# ⚠️ A DATED READING, never live truth: `gh api repos/{owner}/{repo}/rulesets/18794443`, read
# 2026-11-19 (`local-steps` joined 2026-11-18; first read 2026-11-06). No test can reach the ruleset — CI has no token for it and the box has no network in a
# gate — so this constant carries its read date and the residue ledger carries its staleness.
# It read nine contexts on 2026-10-20; `secret-scan` and `test (py3.14)` joined since.
CI_JOB = {
    "ruff": "test",
    "format": "test",
    "shellcheck": "test",
    "pytest": "test",
    "unwired": "test",
    "covscope": "test",
    "mypy-ratchet": "test",
    "adoption": "static",
    "astgrep": "local-steps",
}
# Keyed by (workflow, job) and never by the job id alone: BOTH workflows define a job called `test`,
# and the two are different things — a three-version matrix here, a pure aggregator there.
JOB_PROTECTION = {
    # `test (py3.14)`, not `test (py3.12)`: the mypy ratchet runs on the 3.14 leg ALONE, so the
    # context that has to hold the merge is that leg's own. The other seven legs run on all three
    # versions and any one of them witnesses the hold, which is why ONE witness per job is enough
    # here. The witness is the narrowest leg by CONVENTION, and nothing below reads it that way:
    # what holds a restricted step is its OWN leg's context, asserted by
    # `test_A_STEP_CONFINED_TO_ONE_MATRIX_LEG_RUNS_WHERE_THE_CONTEXT_IS_REQUIRED`. Naming py3.12 here
    # would keep every assertion in this file green, which is why that test exists beside this table.
    ("capture-host-ci.yml", "test"): ("publishes", "test (py3.14)"),
    ("tests.yml", "static"): ("aggregated-by", "test"),
    ("local-steps.yml", "local-steps"): ("publishes", "local-steps"),
}


def _wf_jobs(text):
    """Every job in a workflow, keyed by its id, with its own block — the unit a required context
    covers. The split starts at `jobs:`, because the `on:` keys sit at that same one indent above."""
    start = re.search(r"^jobs:[ \t]*$", text, re.M)
    assert start, "the workflow has no `jobs:` key, so nothing below can mean anything"
    body = text[start.end() :]
    heads = list(re.finditer(r"^  ([A-Za-z_][A-Za-z0-9_-]*):[ \t]*$", body, re.M))
    assert heads, "no job id at one indent under `jobs:`"
    out = {}
    for i, head in enumerate(heads):
        end = heads[i + 1].start() if i + 1 < len(heads) else len(body)
        out[head.group(1)] = body[head.start() : end]
    return out


def _jobs_of(name):
    return _wf_jobs(_wf_named(name))


def _job_contexts(job_text):
    """The check name(s) a job publishes. A matrix job publishes one per combination, so the `name:`
    expression expands over the matrix values it reads — `test (py${{ matrix.python-version }})` is
    three contexts, and the required set names them one by one."""
    m = re.search(r"^    name: (.+?)[ \t]*(?:#.*)?$", job_text, re.M)
    if m is None:
        # A job with no `name:` publishes its id. `local-steps` is such a job, and the ruleset requires it.
        return [job_text.split(":", 1)[0].strip()]
    names = [m.group(1).strip()]
    for ref in re.finditer(r"\$\{\{\s*matrix\.([A-Za-z0-9_-]+)\s*\}\}", names[0]):
        line = re.search(rf"^        {re.escape(ref.group(1))}: \[(.+)\][ \t]*$", job_text, re.M)
        assert line, f"the job name reads matrix.{ref.group(1)}, which no matrix line sets"
        values = re.findall(r"'([^']*)'", line.group(1))
        assert values, f"matrix {ref.group(1)} lists no quoted value"
        names = [n.replace(ref.group(0), v) for n in names for v in values]
    return names


def _residue_open(key, led=None):
    """A `not-required` declaration cites an OPEN residue row, so an advisory job stays legible and a
    second one cannot arrive quietly. The row's own state is that declaration's expiry date.

    NO `not-required` DECLARATION IS LIVE TODAY — the ratchet's was the last one, and it went when
    that leg moved into `test`. The arm stays wired and read because the next advisory job will need
    it, and a vocabulary arm that nothing exercises is one that rots in place. The path is an
    argument so the control can pin both answers: a live row's state belongs to whoever fixes it,
    and pinning one here would red this suite on the day that fix lands."""
    led = pathlib.Path(HERE).parent / "briefs" / "RESIDUE.md" if led is None else pathlib.Path(led)
    if not led.exists():  # pragma: no cover - lane shipped alone
        pytest.skip("residue ledger not present in this checkout")
    for line in led.read_text(encoding="utf-8").splitlines():
        cells = [c.strip() for c in line.split("|")]
        if len(cells) == 8 and cells[1] == key:
            return cells[6] == "OPEN"
    return False


def _holds_a_merge(how, job, jobs, required, row_is_open):
    kind, arg = how
    if kind == "publishes":
        return arg in required and arg in _job_contexts(jobs[job])
    if kind == "aggregated-by":
        agg = jobs.get(arg)
        if agg is None:
            return False
        reads_it = re.search(rf"^    needs: .*\b{re.escape(job)}\b", agg, re.M) is not None
        return any(ctx in required for ctx in _job_contexts(agg)) and reads_it and f"needs.{job}.result" in agg
    if kind == "not-required":
        return row_is_open(arg)
    return False  # an invented vocabulary fails closed, like check.sh's own `*)` arm


def _step_of(job_text, pos):
    """The ONE step a match sits in. A `continue-on-error` on a neighbouring step says nothing about
    this leg, and a job-wide read would call the adoption leg advisory on live text today."""
    heads = [h.start() for h in re.finditer(r"^      - ", job_text, re.M)]
    start, end = 0, len(job_text)
    for i, head in enumerate(heads):
        if head <= pos:
            start, end = head, (heads[i + 1] if i + 1 < len(heads) else len(job_text))
    return job_text[start:end]


def _reports_regardless(job_text, pos):
    """Job level voids every context the job publishes; step level voids the one step. Any value but
    a literal `false` counts as soft, so an expression nobody here can evaluate fails closed."""
    soft = r"continue-on-error:[ \t]*(?!false\b)"
    if re.search(rf"^    {soft}", job_text, re.M):
        return True
    return re.search(rf"^        {soft}", _step_of(job_text, pos), re.M) is not None


def _job_gap(leg_job, evidence, wf_for, jobs_for, protection, required, row_is_open):
    """ONE classifier over four drifts, read twice — over the real wiring and over a plant — so a
    control cannot drift away from the check it is controlling."""
    gap = {"unplaced": [], "misplaced": [], "advisory": [], "undeclared": [], "unprotected": []}
    for leg, job in leg_job.items():
        wf = wf_for(leg)
        jobs = jobs_for(wf)
        if job not in jobs:
            gap["unplaced"].append(f"{leg} → {wf}:{job}")
            continue
        hit = re.search(evidence[leg], jobs[job], re.M)
        if hit is None:
            gap["misplaced"].append(f"{leg} → {wf}:{job}")
        elif _reports_regardless(jobs[job], hit.start()):
            gap["advisory"].append(f"{leg} → {wf}:{job}")
        how = protection.get((wf, job))
        if how is None:
            gap["undeclared"].append(f"{wf}:{job}")
        elif not _holds_a_merge(how, job, jobs, required, row_is_open):
            gap["unprotected"].append(f"{wf}:{job} ({how[0]})")
    return {k: sorted(set(v)) for k, v in gap.items()}


def test_EVERY_BLOCKING_LEG_SITS_IN_A_JOB_THAT_HOLDS_THE_MERGE():
    """FOUR ways this side drifts. `unplaced` catches a renamed job, `misplaced` catches a step moved
    into another job, `undeclared` catches a new job carrying a leg, and `unprotected` catches a job
    that holds no merge — including the ratchet, whose cited row is the only thing excusing it."""
    legs = _legs(open(CHECK, encoding="utf-8").read())
    assert sorted(CI_JOB) == sorted(CI_EVIDENCE), "every declared leg needs a pattern AND a job"
    assert [leg for leg in legs if leg not in CI_JOB] == [], f"blocking leg(s) with no declared job: {legs}"
    real = _job_gap(
        CI_JOB,
        CI_EVIDENCE,
        lambda leg: CI_WORKFLOW.get(leg, "capture-host-ci.yml"),
        _jobs_of,
        JOB_PROTECTION,
        REQUIRED_CONTEXTS,
        _residue_open,
    )
    assert real["unplaced"] == [], f"leg(s) declared into a job the workflow does not define: {real['unplaced']}"
    assert real["misplaced"] == [], f"leg(s) whose step is not in the declared job: {real['misplaced']}"
    assert real["undeclared"] == [], f"job(s) carrying a leg with no merge-hold declaration: {real['undeclared']}"
    assert real["advisory"] == [], f"leg(s) whose own CI step reports regardless: {real['advisory']}"
    assert real["unprotected"] == [], f"job(s) whose declared merge-hold does not hold: {real['unprotected']}"
    assert len(CI_JOB) >= 8, f"only {sorted(CI_JOB)} — the population shrank, so this read proves less"
    kinds = sorted(
        {JOB_PROTECTION[(CI_WORKFLOW.get(leg, "capture-host-ci.yml"), job)][0] for leg, job in CI_JOB.items()}
    )
    # TWO arms are live, and that is this move's visible consequence: no job carrying a blocking leg
    # is advisory any more. `not-required` keeps its place in the vocabulary, exercised by the plant
    # below and by the ledger reader's own control.
    assert kinds == ["aggregated-by", "publishes"], f"both live arms must stay read: {kinds}"


def test_a_JOB_THAT_HOLDS_NO_MERGE_IS_NAMED():
    """The plant, over the real workflow with wrong declarations, so the classifier faces live text.
    A step placed in an undeclared job drifts twice, and both names are kept on purpose.

    `supply-chain` carries the `publishes` refusal now that the advisory mypy job is gone: it is a
    real job publishing a real context, and that context is in no required set."""
    plant = _job_gap(
        {
            "ruff": "supply-chain",
            "format": "no-such-job",
            "shellcheck": "mutation-diff",
            "pytest": "test",
            "unwired": "changes",
        },
        CI_EVIDENCE,
        lambda leg: "capture-host-ci.yml",
        _jobs_of,
        {
            ("capture-host-ci.yml", "supply-chain"): ("publishes", "supply-chain (advisory)"),
            ("capture-host-ci.yml", "test"): ("not-required", "no-such-residue-row"),
            ("capture-host-ci.yml", "changes"): ("invented-kind", "whatever"),
        },
        REQUIRED_CONTEXTS,
        _residue_open,
    )
    assert plant == {
        "unplaced": ["format → capture-host-ci.yml:no-such-job"],
        "misplaced": [
            "ruff → capture-host-ci.yml:supply-chain",
            "shellcheck → capture-host-ci.yml:mutation-diff",
            "unwired → capture-host-ci.yml:changes",
        ],
        "advisory": [],
        "undeclared": ["capture-host-ci.yml:mutation-diff"],
        "unprotected": [
            "capture-host-ci.yml:changes (invented-kind)",
            "capture-host-ci.yml:supply-chain (publishes)",
            "capture-host-ci.yml:test (not-required)",
        ],
    }, f"CONTROL: the classifier no longer names a planted drift: {plant}"


def test_A_LEG_WHOSE_OWN_STEP_IS_SOFT_IS_NAMED():
    """The plant for the third reading, aimed at a REAL soft step — `tests.yml` runs fixture
    verification as informational — inside the very job that carries this lane's adoption leg. The
    job declaration is the true one, so the only thing under test here is the step's own scope."""
    plant = _job_gap(
        {"soft": "static"},
        {"soft": r"^\s*run: node tools/verify-fixtures\.mjs --check\s*$"},
        lambda leg: "tests.yml",
        _jobs_of,
        {("tests.yml", "static"): ("aggregated-by", "test")},
        REQUIRED_CONTEXTS,
        _residue_open,
    )
    assert plant["advisory"] == ["soft → tests.yml:static"], f"CONTROL: a soft step no longer reads soft: {plant}"
    assert plant["misplaced"] == [], f"the planted pattern must MATCH, or it tests nothing: {plant}"
    assert plant["unprotected"] == [], "and the job's real declaration still holds"


def test_the_MATRIX_job_publishes_one_context_PER_VERSION():
    """The expansion is the only place this file computes a check name rather than reading one, so it
    gets its own control. Three required contexts come from one `name:` line and one matrix list."""
    jobs = _jobs_of("capture-host-ci.yml")
    assert sorted(_job_contexts(jobs["test"])) == ["test (py3.12)", "test (py3.13)", "test (py3.14)"]
    assert _job_contexts(jobs["supply-chain"]) == ["supply-chain (advisory)"], "a plain name is one context"
    assert _job_contexts("  j:\n    name: foo (bar)   # not part of it\n") == ["foo (bar)"], (
        "a trailing comment is not part of a name"
    )
    assert _job_contexts(jobs["changes"]) == ["relevance (capture-host)"]
    # It read [] until 2026-12-26. `local-steps` has no name, and its check on a PR is called `local-steps`.
    assert _job_contexts("  nameless:\n    runs-on: ubuntu-latest\n") == ["nameless"], (
        "a job with no name publishes its id"
    )
    assert _job_contexts(_jobs_of("tests.yml")["test"]) == ["test"]


def test_the_LEDGER_READER_SEPARATES_AN_OPEN_ROW_FROM_A_CLOSED_ONE(tmp_path):
    """`not-required` is the one arm whose evidence sits outside the workflows, so a closed row ends
    the declaration it excuses. This read used to pin the ratchet's own live row, and that row is the
    one THIS unit closes — a test that asserts a row stays OPEN reds on the day the fix lands. The
    rows below are written here, so the three answers are the reader's and nobody else's."""
    led = tmp_path / "RESIDUE.md"
    led.write_text(
        "| key | logged | source | defect | evidence | state |\n"
        "| a-row-that-is-open | 2026-11-14 | `x` | d | e | OPEN |\n"
        "| a-row-that-closed | 2026-11-14 | `x` | d | e | fixed #1 |\n"
        "not a row at all\n",
        encoding="utf-8",
    )
    assert _residue_open("a-row-that-is-open", led), "an OPEN row excuses the job that cites it"
    assert not _residue_open("a-row-that-closed", led), "a closed row stops excusing anything"
    assert not _residue_open("a-row-that-is-absent", led), "CONTROL: an absent row cannot excuse a job"


def _matrix_legs_of_step(job_text, pos):
    """The matrix value(s) a step's own `if:` confines it to — `[]` when it runs on every leg.

    A JOB's declaration covers every context the job publishes, and a step restricted to one matrix
    leg is covered by exactly one of them. `_job_gap` reads the job as one text and cannot see the
    difference, so the narrowing lives here."""
    step = _step_of(job_text, pos)
    named = re.search(r"^        if: .*matrix\.python-version ==[ \t]*'([^']+)'", step, re.M)
    return [] if named is None else [named.group(1)]


def test_A_STEP_CONFINED_TO_ONE_MATRIX_LEG_RUNS_WHERE_THE_CONTEXT_IS_REQUIRED():
    """The hazard this unit created, and the leg that closes it. The ratchet runs on 3.14 alone, so
    the claim that it holds a merge is true only while `test (py3.14)` sits in the required set.
    Moving the step onto 3.12 would keep every assertion above green and still answer a different
    question from the one the box asks."""
    jobs = _jobs_of("capture-host-ci.yml")
    hit = re.search(CI_EVIDENCE["mypy-ratchet"], jobs["test"], re.M)
    assert hit, "the ratchet's own evidence is not in the `test` job at all"
    legs = _matrix_legs_of_step(jobs["test"], hit.start())
    assert legs == ["3.14"], f"the ratchet step names no single matrix leg: {legs}"
    for leg in legs:
        assert f"test (py{leg})" in REQUIRED_CONTEXTS, f"the ratchet runs on a leg no required context covers: {leg}"
        assert f"test (py{leg})" in _job_contexts(jobs["test"]), "and the job has to publish that very context"


def test_a_LEG_RESTRICTION_IS_READ_FROM_THE_STEP_AND_NOT_THE_JOB():
    """CONTROL, over both answers. An unrestricted step reads as every leg; a step pinned to 3.9
    reads as 3.9 — and `test (py3.9)` is in no required set, which is the drift above."""
    job = (
        "  test:\n"
        "    steps:\n"
        "      - name: every leg\n"
        "        if: needs.changes.outputs.run == 'true'\n"
        "        run: |\n"
        "          python -m mypy --ignore-missing-imports --explicit-package-bases .\n"
        "      - name: one leg only\n"
        "        if: needs.changes.outputs.run == 'true' && matrix.python-version == '3.9'\n"
        "        run: |\n"
        "          python -m mypy --ignore-missing-imports --explicit-package-bases .\n"
    )
    found = list(re.finditer(CI_EVIDENCE["mypy-ratchet"], job, re.M))
    assert len(found) == 2, f"the plant must carry both shapes, or it tests one: {len(found)}"
    assert _matrix_legs_of_step(job, found[0].start()) == [], "an unrestricted step runs on every leg"
    assert _matrix_legs_of_step(job, found[1].start()) == ["3.9"], "and a restricted one names its own"
    assert "test (py3.9)" not in REQUIRED_CONTEXTS, "CONTROL: the planted leg is one nothing requires"


# ── THE ADOPTION REGISTRY ─ residue 2026-11-05-the-capture-host-gate-does-not-run-the-verdict-adoption-
# check. `tools/verdict-adoption.json` rows every capture-host/**/*.py file, and no local gate could
# read it: three units reached a green `check.sh` beside a red required context over a file in this
# lane — #4362 over a comment block, #4388 over a status word inside a FILENAME, one over a new test
# file. `--lane capture-host/` is ONE SLICE of that gate (7 s against 172 s), never the whole one.
def test_the_adoption_slice_is_a_BLOCKING_child_so_a_red_in_it_fails_the_run(tmp_path):
    """All three arrivals above were population reds, which the slice reads. A leg that only reported
    would have left all three green here and red in CI, which is the state this closes."""
    p, ran = _run(tmp_path, adoption_rc=1)
    assert "adoption" in ran, "the leg never ran"
    assert p.returncode == 1
    v = _verdict(tmp_path)
    assert v["status"] == "FAIL" and v["result"]["statuses"]["adoption"] == "FAIL"
    assert v["result"]["firstFailure"] == "adoption"


def test_an_exit_2_from_the_slice_is_UNKNOWN_because_the_tool_COULD_NOT_LOOK(tmp_path):
    """The tool publishes two codes and they are not the same claim: 1 is a red it read, 2 is "I could
    not look" — a lane filter matching nothing, or an adoption it could not read. A refusal reported as
    a finding sends the next session to a diff that is fine."""
    p, _ = _run(tmp_path, adoption_rc=2)
    assert p.returncode == 1, "§3d: the shell's verdict stays non-zero"
    v = _verdict(tmp_path)
    assert v["status"] == "UNKNOWN" and v["result"]["statuses"]["adoption"] == "UNKNOWN"
    assert v["result"]["fail"] == 0, "a refusal is not a finding"


def test_a_box_with_no_node_reads_NOT_RUN_for_the_slice_and_never_a_PASS(tmp_path):
    """An absent interpreter leaves a registry UNREAD, and the registry is right there — so this is the
    shellcheck-127 shape, never a green. Measured on the capture box 2026-11-05: node 22 is installed
    and npm is not, so the leg had to work from node alone or report that it could not."""
    p, ran = _run(tmp_path, node_present=False)
    assert "adoption" not in ran, "no stub can have run"
    v = _verdict(tmp_path)
    assert v["result"]["statuses"]["adoption"] == "NOT_RUN" and v["status"] == "UNKNOWN"
    # `astgrep` runs under the same node, so the two are absent together.
    assert v["result"]["statuses"]["astgrep"] == "NOT_RUN"
    assert v["population"] == {"checked": 7, "eligible": 9, "excluded": 2}
    assert "NOT RUN" in p.stdout


def test_the_adoption_slice_reads_the_tree_above_this_lane_by_default():
    """The sandbox names its own registry, so no run above can see the default move."""
    with open(CHECK, encoding="utf-8") as fh:
        assert 'ADOPTION_ROOT="${ADOPTION_ROOT:-..}"' in fh.read()


def test_a_checkout_with_no_registry_convicts_NOTHING_and_prints_that_state(tmp_path):
    """The OTHER absence, and it is not the same one. A tree carrying no registry puts none of its own
    files in any population, so there is nothing to read and nothing this gate could miss. `mypy_ratchet`
    already answers its own absent tool this way: return 0 and say so. One worktree on the capture box
    is exactly this tree, so the branch is measured, not hypothetical."""
    empty = tmp_path / "no-registry"
    empty.mkdir()
    p, ran = _run(tmp_path, adoption_root=empty)
    assert "adoption" not in ran, "node cannot be invoked when there is nothing to read"
    assert p.returncode == 0 and "carries no adoption registry" in p.stdout
    v = _verdict(tmp_path)
    assert v["status"] == "PASS" and v["result"]["statuses"]["adoption"] == "PASS"


# ── THE HOUSE RULES ─ `tools/astgrep-gate.mjs` reads every authored module of this lane, and CI holds a
# merge on it. A counter with no allow-list entry passed this script and failed there (board #28380).
@pytest.mark.parametrize("rc, status, fails", [(1, "FAIL", 1), (2, "UNKNOWN", 0)])
def test_the_house_rules_are_a_BLOCKING_child_and_each_code_keeps_its_own_claim(tmp_path, rc, status, fails):
    """1 is a finding. 2 is "nothing was examined". The two stop the run, and only the first is a finding."""
    p, ran = _run(tmp_path, astgrep_rc=rc)
    assert "astgrep" in ran, "the leg never ran"
    assert p.returncode == 1
    v = _verdict(tmp_path)
    assert v["status"] == status and v["result"]["statuses"]["astgrep"] == status
    assert v["result"]["statuses"]["adoption"] == "PASS", "the other node leg keeps its own result"
    assert v["result"]["fail"] == fails


def test_an_absent_ast_grep_reads_NOT_RUN_and_never_a_PASS(tmp_path):
    """A worktree with no `node_modules` has node and no `ast-grep`, so the rules are there and unread."""
    p, ran = _run(tmp_path, astgrep_installed=False)
    assert "astgrep" not in ran and "adoption" in ran
    assert p.returncode == 1 and "ast-grep is not installed" in p.stdout
    v = _verdict(tmp_path)
    assert v["result"]["statuses"]["astgrep"] == "NOT_RUN" and v["status"] == "UNKNOWN"
    assert v["population"] == {"checked": 8, "eligible": 9, "excluded": 1}


def test_a_tree_with_no_astgrep_gate_has_no_house_rule_to_read(tmp_path):
    """The mutation scratch is a copy of this lane alone. It holds no tool, so there is nothing to miss."""
    empty = tmp_path / "no-tool"
    empty.mkdir()
    p, ran = _run(tmp_path, adoption_root=empty)
    assert "astgrep" not in ran
    assert p.returncode == 0 and "carries no astgrep gate" in p.stdout
    assert _verdict(tmp_path)["result"]["statuses"]["astgrep"] == "PASS"
