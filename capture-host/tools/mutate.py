#!/usr/bin/env python3
# tepna-capture — tools/mutate.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# MUTATION AUDIT for capture-host — the Python half of the gap TEST-AUDIT-FINDINGS §34 recorded, and
# the sibling of the JS side's tools/mutate.mjs.
#
# WHY, ON A TREE THAT IS ALREADY AT 100%. Coverage answers "was this line executed?". Mutation answers
# "would any test NOTICE if it were wrong?" Those are different questions, and the gap between them is
# exactly where a fully-covered line sits under an assertion that never looks at the value it produced.
#
# ⚠️ THIS IS AN AUDIT TOOL, NOT A GATE. A survivor proves only that the suite cannot see a change at
# that line — nothing more. Many survivors are legitimately untestable: an unreachable defensive
# branch, a log string, a float boundary, a `or 0` on a value that is never None in practice. Wiring a
# whole-tree kill-rate threshold into CI means redding on those, and a gate that reds on the
# untestable gets switched off — which is worse than not having it. The form that belongs in CI is
# DIFF-SCOPED: mutate only the lines a PR touched and require those killed. Not built here yet.
#
# ── Three things about mutmut 3.x that cost an hour each, recorded so they cost nobody else ──────────
#
# 1. `mutmut run --paths-to-mutate X` is 2.x. In 3.7 `run` takes ONLY `--max-children` and positional
#    mutant-name globs; scoping is config-file work. Check the CLI against the version you install.
# 2. `create_mutants` processes EVERY path in `source_paths` before the name filter is applied, so
#    `source_paths = ["."]` walks into `.venv` and dies generating invalid syntax for aiohttp — and
#    even a correct 27-module list spends its whole budget generating mutants for capture.py that a
#    `"diskguard.*"` filter then discards. ONE module per run is the only fast shape.
# 3. mutmut copies the tree to `mutants/` and runs pytest THERE. Any test that reads the filesystem
#    relative to its own location behaves differently in the copy — `test_shell_surface.py` finds no
#    `.sh` files and fails unconditionally, which would mark every mutant "killed" and report a
#    beautiful, meaningless 100%. Per-module test selection avoids it; a whole-suite run does not.
#
# ── Bounding a run, added 2026-08-02 after webmon went unmeasured ────────────────────────────────────
#
# 4. THE PER-MODULE CAP WAS A FLAT `--timeout 3600`, and a flat number fits nothing here: it is ~15000x
#    pull_session's clean run and not quite 2x what webmon needs. webmon blew it TWICE and, because
#    TimeoutExpired propagated straight out of run_one, each attempt died with a traceback and left no
#    measurement at all — so the audit recorded webmon as simply unmeasured rather than as "ran this
#    long, got this far". The cap is now DERIVED from the module's own clean run (300x, floor 1800 s);
#    a cap that IS hit still reports its partial counts, behind an explicit `timed_out` flag; and
#    `--budget` skips an over-budget module loudly. Ported from the JS sibling tools/mutate.mjs (#702),
#    which reached the same conclusions on the same day from the same failure.
# 4b. THE PER-MODULE CAP CANNOT SEE A SINGLE SPINNING MUTANT, and item 4 is about the wrong unit. A
#    module budget cannot tell "24 mutants each taking their share" from "23 done + 1 looping forever",
#    so the run wedges with the cap nowhere near hit. Measured 2026-08-30 on
#    `capture.x_clock_watchdog__mutmut_*`: one worker at 29:26 CPU out of 29:27 wall, 23 siblings at
#    zero, no scratch writes for 5 min. capture.py's derived cap was 243370 s (67.6 HOURS), so nothing
#    was going to stop it. Mutating a sleep or a timeout inside a watchdog loop is an ordinary way to
#    produce a mutant that never returns.
#    mutmut ALREADY solves this and we simply never set the knob — do not build a second mechanism.
#    `wall_time_limit_s = (estimated_time_of_tests + timeout_constant) * timeout_multiplier`, where the
#    estimate is per-MUTANT (the summed duration of the tests covering that function), enforced with
#    SIGXCPU. The default multiplier is 15, which is generous once a function is covered by many tests:
#    the spinning mutant above needed a sum of only ~116 s to buy itself half an hour. `3.0` keeps a
#    healthy mutant well clear (it is 3x its own measured cost, not a flat number) while bounding a
#    runaway at minutes. A mutant that DOES exceed it is recorded `timeout`, i.e. unmeasured — never
#    counted as killed, so a tight bound cannot manufacture a pass.
# 5. MEASURE FIRST, THEN DECIDE. `--estimate` times one clean run of the selection and prints what the
#    module will cost, without generating a single mutant. Measured 2026-08-02 on 24 cores:
#      pull_session     5 test files,  45 tests →  0.2-6.3 s clean ·  466 mutants
#      storage_targets  4 test files            →  ~0.4 s clean    · 1073 mutants
#      webmon          11 test files, 518 tests → 22.3 s clean     · 2345 mutants → 6680 s cap
#    The spread is the point: the dominant cost is the test SELECTION, and mutmut pays it once for
#    stats collection (a coverage pass over every selected test) before testing a single mutant.
# 6. A SKIP IS NOT A PASS — `main` exits non-zero when any module was skipped, for the same reason the
#    tool refuses to present a timed-out module as complete.
#
# Each run happens in a scratch copy under /tmp so the live pyproject.toml is never rewritten (the
# capture-host tree is shared with a running daemon and other sessions).
#
#   python tools/mutate.py diskguard alerts bonding clockcfg
#   python tools/mutate.py webmon --estimate         # what will this cost, before it costs it?
#   python tools/mutate.py --list

from __future__ import annotations

import argparse
import json
import os
import platform
import shutil
import pathlib
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))
from mutation_diff import (  # noqa: E402  (after the sys.path fix above)
    SCOPED_DRIVER,
    SCOPED_SIZE_UNKNOWN,
    SCRATCH_OWNER_FILE,
    available_bytes_from_meminfo,
    memory_refusal,
    mutmut_run_argv,
    owner_record,
    proc_start_ticks,
    prune_scratches,
    refresh_scratch,
    resolve_interpreter,
    scope_violation,
    scoped_function_of_glob,
    scratch_name,
    stage_capture_host_view,
    stage_root_reads,
    staged_root_reads,
    unstageable_root_reads,
    GENERATION_DONE_RE,
    mark_generation_complete,
    scratch_generation_reusable,
    UNKNOWN_SIZE_WORKERS,
    generation_cap_sec,
    generation_timeout_reason,
    results_timeout_reason,
    generator_pin_refusal,
    installed_generator,
    pinned_generator,
    merge_mutants_size,
    size_record_refusal,
    merge_prework,
    remembered_mutants_size,
    PREWORK_FILE,
    selection_hash,
    stats_pass_seconds,
    reap_group_on_signal,
    stream_bounded,
    workers_that_fit,
)

RESULTS_CAP_SEC = 300.0
# The bound on the `mutmut results` READ, unchanged in value from the `timeout=300` it replaces — this
# fix is about catching it and reaping the group, not about retuning it. Reading a finished run's
# per-mutant outcomes is a file walk; 300 s is already orders above its measured cost.

DEV_REQUIREMENTS_FILE = "requirements-dev.txt"
# Where the generator PIN lives. Read only when a record flag is set, and an unreadable file is NO
# KNOWLEDGE: `generator_pin_refusal` then has nothing to disagree with and lets the run record.


def _dev_requirements_text():
    """The pin file's text, or "" when this tree does not carry it."""
    try:
        return (HERE / DEV_REQUIREMENTS_FILE).read_text(encoding="utf-8")
    except OSError:
        return ""


SIZES_FILE = "mutation-sizes.json"
# The COMMITTED generated-size record, beside this tool. Read on every fresh scratch — which is every CI
# run — and written only by `--record-sizes`, so an ordinary run never dirties the tree.

# The COMMITTED stats-pass record, on exactly those terms and for the same reason: `mutation_diff`
# names the file, the gate reads it, and only `--record-prework` writes it. It is what replaced the
# 2.0 trace factor, so the one thing that must never happen to it is a hand-typed number.
PREWORK_RECORD_FILE = PREWORK_FILE

from mutation_sweep import (  # noqa: E402
    BUDGET_OK,
    SWEEP_CRITERION,
    SWEEP_GATE,
    budget_verdict,
    deselect_args,
    deselect_notes,
    inherited_ini_options,
    select_tests,
    sweep_exit_verdict,
    sweep_verdict_fields,
)

import verdict as VD  # noqa: E402


def _primary_checkout_venv() -> str | None:
    """The venv of the checkout this worktree shares its object store with, or None. IO only — the
    decision is `mutation_diff.resolve_interpreter`, the same one `tools/mutate_diff.py` uses."""
    try:
        r = subprocess.run(
            ["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], cwd=HERE, capture_output=True, text=True
        )
    except OSError:
        return None
    if r.returncode != 0 or not r.stdout.strip():
        return None
    return str(Path(r.stdout.strip()).parent / "capture-host" / ".venv" / "bin" / "python")


# #3171 gave the GATE (`tools/mutate_diff.py`) a worktree-runnable interpreter and left the AUDIT tool
# on a hardcoded path — the same defect one file over, found the first time the audit was needed from a
# worktree. Same resolver, same order: an explicit `MUTATE_DIFF_PYTHON`, then the primary checkout's
# venv, then this tree's own.
_PY_CANDIDATES = [c for c in (_primary_checkout_venv(), str(HERE / ".venv" / "bin" / "python")) if c]
_PY_PATH, _PY_NOTE = resolve_interpreter(
    os.environ.get("MUTATE_DIFF_PYTHON"), _PY_CANDIDATES, lambda pth: Path(pth).exists()
)
VENV_PY = Path(_PY_PATH) if _PY_PATH else HERE / ".venv" / "bin" / "python"


def _generator_of(python: Path) -> str | None:
    """The mutmut version of the interpreter that GENERATES, or None when it cannot say. This process may
    run under another interpreter, so `installed_generator()` can name a version that wrote no mutant."""
    probe = "import importlib.metadata as m; print(m.version('mutmut'))"
    try:
        r = subprocess.run([str(python), "-c", probe], capture_output=True, text=True)
    except OSError:
        return None
    return (r.stdout.strip() or None) if r.returncode == 0 else None


# §2 (OXYII-G1-FOLLOWUPS) — mutmut's exit-code cache is a function of the TESTS, but this file keys its
# scratch REUSE on the module source hash alone, so a scratch reused after a test was added/modified
# serves stale verdicts and the new killer goes uncredited on the first run. mmeta invalidates just the
# results cache (keeping the expensive mutant source + warm .pyc) when the test tree moves. Loaded by
# path: these tools run as scripts, so sys.path[0] is tools/, not the root where mmeta lives.
import importlib.util as _ilu  # noqa: E402

_mmspec = _ilu.spec_from_file_location("mmeta", HERE / "mmeta.py")
# spec_from_file_location returns None when it cannot determine a loader, and `.loader` is
# itself optional. Both were being dereferenced unchecked: the failure mode was an
# AttributeError on None several lines later, blaming the wrong thing. Fail here, saying what
# could not be loaded.
if _mmspec is None or _mmspec.loader is None:
    raise ImportError(f"cannot load mmeta from {HERE / 'mmeta.py'}")
mmeta = _ilu.module_from_spec(_mmspec)
_mmspec.loader.exec_module(mmeta)

# ⚠️ TESTS THAT SCAN SOURCE TEXT CANNOT RUN AGAINST A MUTANT FILE, and excluding them is correctness,
# not convenience. mutmut 3 generates ONE file holding every mutant inline (`x_f__mutmut_1`, `_2`, …)
# and dispatches at runtime — so a test that greps the source sees all of them at once. Measured:
# test_no_deprecated_apis.py scans for bleak's deprecated bare `adapter` kwarg, and mutmut's string
# mutation of `"bluez"` → `"BLUEZ"` inside pull_session.py trips it on EVERY run including the
# baseline, which mutmut then reports as "not checked" for the whole module. The test is right about
# real source; it simply cannot be asked about generated source.

# Modules whose value is the JSON they print rather than a contract anyone depends on.
SKIP = {"probe_oxyii_ppg.py", "probe_polar_onboard.py", "ppg_grid_check.py", "adapter_ab.py"}

# ── THE TWO BOUNDS, AND WHY THERE ARE TWO ────────────────────────────────────────────────────────
# mutmut bounds each mutant at `(the covering tests' BASELINE durations + timeout_constant) *
# timeout_multiplier` (`mutmut/workers/isolation.py:875`). The baseline runs UNMUTATED code, so a wait
# only a mutant can lengthen never enters the bound that judges it, and the mutant reads UNDECIDED
# (timeout) however sensitive the suite is. Measured in a 13-mutant lab on 2026-10-20: three mutants
# that lengthen one `time.sleep` read `timeout` at 3.0 and were all KILLED at 15.0, in 6.6 s.
#
# 3.0 stays the FIRST bound: it is what keeps a mutant that lengthens a watchdog loop from running for
# 67 hours, which is the measurement in §4 of this file's header. 15.0 is mutmut's own default
# (`mutmut/configuration.py:203`), used for the RETRY of a mutant that hit the first bound — a
# pre-stated number from upstream rather than one derived from the run it judges (CLAUDE.md §🧾).
# A retry costs only the timed-out mutants: changing `timeout_multiplier` makes mutmut reset the
# timeout verdicts ALONE and keep every other one from cache (`_apply_config_change_invalidation`).
TIMEOUT_MULTIPLIER = 3.0
WIDE_TIMEOUT_MULTIPLIER = 15.0

# ⚠️ EVERY PYTEST RULE THE REAL SUITE RUNS UNDER IS INHERITED HERE, not restated — see
# `mutation_sweep.inherited_ini_options` for the refusal this template once produced by carrying
# `testpaths` alone.
CONFIG = """
[tool.pytest.ini_options]
testpaths = ["tests"]
{inherited}
[tool.mutmut]
source_paths = [{source!r}]
also_copy = [{also_copy}]
pytest_add_cli_args_test_selection = [{tests}]
do_not_mutate = ["tests/*"]
timeout_multiplier = {timeout_multiplier}
"""


def modules() -> list[str]:
    return sorted(p.name for p in HERE.glob("*.py") if p.name not in SKIP)


def tests_for(module: str) -> list[str]:
    """Test files for `module`, own-name first. THE READ IS PLUMBING; the selection is in
    `mutation_sweep.select_tests`, inside the coverage floor.

    Exclusions are now REPORTED rather than dropped silently: a mutant killed only by an excluded
    test is reported as SURVIVING, which manufactures work, and that cost was previously invisible."""
    stem = module[:-3]
    candidates = []
    for t in sorted((HERE / "tests").glob("test_*.py")):
        try:
            candidates.append((f"tests/{t.name}", t.read_text(encoding="utf-8")))
        except OSError:
            continue  # an unreadable test cannot be offered as a killer; missing one WIDENS the
            # surviving set, which over-reports rather than falsely greening
    kept, dropped = select_tests(candidates, stem)
    for d in dropped:
        print(f"  note: {d} excluded from {module}'s selection — a mutant killed ONLY by it will read as SURVIVING")
    # Node-id exclusions are reported on the SAME terms as file ones: the cost is identical (a mutant
    # killed only by that test reads as surviving), so hiding them would reintroduce exactly the
    # invisible false-survivor this reporting exists to prevent.
    for nodeid in deselect_notes(module, kept):
        print(f"  note: {nodeid} deselected from {module}'s run — a mutant killed ONLY by it will read as SURVIVING")
    return kept


def clean_run_seconds(tests: list[str], cap_sec: float = 3600.0) -> tuple[float, bool]:
    """Time ONE clean run of this module's test selection. Returns `(seconds, passed)`.

    🔴 THE SECOND ELEMENT IS THE FIX. This used to return the elapsed time ALONE, discarding the
    subprocess return code entirely — so a clean run that failed instantly (a collection error, a bad
    path, a missing plugin) returned ~0.2 s, and the budget derived from it collapsed to the 1800 s
    floor. For a module whose real clean run is 21.5 s that is 6450 s of budget silently becoming
    1800, i.e. the documented "webmon exceeded the per-module timeout twice" outcome arriving through
    a different door. **The elapsed time of a crashed run is still a well-formed float**, so nothing
    downstream could tell the two apart.

    This is CLAUDE.md §4b's family: capture the status of the command itself, not a plausible-looking
    number it produced on the way to failing."""
    # ⚠️ THE DESELECTIONS MUST APPLY HERE TOO, and forgetting that made the whole gate refuse.
    # `deselect_args()` was wired into the mutmut CONFIG (so MUTANT runs honour it) and not into this
    # baseline, so the two tests that query git about the tree they run in failed here — mutmut's
    # scratch is a COPY, not a repo — and `clean_ok` came back False. The caller then reports
    # "no budget: the clean run did not pass", every glob fails, and `mutate_diff` REFUSES.
    # Measured 2026-08-31: that is why capture.py never produced a survivor list, on #1954, on #1959,
    # and on a re-run against current main. Reproduced by `git archive origin/main | tar -x` into a
    # non-git dir: exactly 2 failed, 5537 passed — both of them entries in DESELECTED_TESTS.
    # The selection this times must be the selection that will be RUN, or it is timing a different
    # thing than the one it licenses.
    t0 = time.monotonic()
    r = subprocess.run(
        [str(VENV_PY), "-m", "pytest", "-q", "-p", "no:cacheprovider", *tests, *deselect_args()],
        cwd=HERE,
        capture_output=True,
        text=True,
        # `cap_sec` is the rest of the caller's step limit. A run that passes it raises
        # `subprocess.TimeoutExpired`, and `mutate_diff` turns that into a named refusal.
        timeout=min(3600.0, cap_sec),
    )
    elapsed = time.monotonic() - t0
    # 🔴 SAY WHICH TEST FAILED. `capture_output=True` collected pytest's report and this function
    # threw it away, so the only thing reaching a caller was `False` — surfacing downstream as
    # "no budget: the clean run did not pass, so its duration measures nothing" and, from there, as
    # `mutate-diff: REFUSING`. Honest, and undiagnosable: three CI runs and a local reproduction were
    # spent working out WHICH test it was, because the run that already knew did not say.
    #
    # A refusal must carry its reason. The failure is nearly always a test that cannot pass in
    # mutmut's scratch tree (a copy, not a repo) and the remedy is a DESELECTED_TESTS entry — but you
    # can only write that entry if you are told the node id.
    if r.returncode != 0:
        lines = [
            ln
            for ln in (r.stdout or "").splitlines()
            if ln.startswith(("FAILED", "ERROR")) or " error" in ln.lower()[:40]
        ]
        print(
            f"    clean run FAILED (exit {r.returncode}) after {elapsed:.1f}s — "
            f"{len(lines) or 'no'} FAILED/ERROR line(s):",
            flush=True,
        )
        for ln in lines[:20]:
            print(f"      {ln}", flush=True)
        # 🔴 THE SUMMARY LINE IS NOT THE REASON. pytest's `FAILED …` line carries only the FIRST line
        # of the assertion message; the body — which is the part that says WHAT failed — lands in the
        # FAILURES section above it. Printing the summary alone produced
        # `AssertionError: shellcheck findings:` with nothing after, and I read that emptiness as
        # evidence the tool had printed nothing, and started theorising from it. It was this filter
        # truncating, not the tool being silent. A reporter that drops the body manufactures exactly
        # the wrong conclusion, which is worse than reporting nothing at all.
        block = r.stdout or ""
        if "= FAILURES =" in block:
            body = block.split("= FAILURES =", 1)[1].splitlines()
            keep = [ln for ln in body if ln.strip()][:40]
            if keep:
                print("    ---- assertion detail (first 40 non-blank lines of FAILURES) ----", flush=True)
                for ln in keep:
                    print(f"      {ln}", flush=True)
        if not lines:
            # No FAILED lines at all is a DIFFERENT failure — a collection error, a missing plugin, an
            # import crash. Show the tail rather than printing nothing and implying there was nothing.
            tail = (r.stdout or r.stderr or "").strip().splitlines()[-12:]
            print(
                "      (no FAILED/ERROR lines — showing the tail, this is likely a collection "
                "or import failure rather than a test assertion)",
                flush=True,
            )
            for ln in tail:
                print(f"      {ln}", flush=True)
    return elapsed, r.returncode == 0


def _publish_absent_root_reads(tree, names) -> list[str]:
    """Name the declared root reads no staging could answer, and say on stderr what the gap costs.

    A SKIP IS NOT A PASS, one layer below the module-level rule in this file's header. A test that
    reads one of these paths skips or fails inside the scratch, so every mutant it would have killed
    survives and reads like an honest survivor (`mutation_diff.unstageable_root_reads`).

    This prints and never refuses: a declared corpus path is honestly absent on a box holding no
    corpus, and a refusal would red the gate there. The list reaches the verdict object either way —
    an empty one is the positive control that says the question WAS asked.
    """
    absent = unstageable_root_reads(tree, names)
    if absent:
        shown = ", ".join(absent[:8])
        more = f" (+{len(absent) - 8} more)" if len(absent) > 8 else ""
        print(
            f"  ! {len(absent)} declared root read(s) reached no scratch: {shown}{more}"
            " — a test reading one of these skips inside the scratch, and a skip kills no mutant",
            file=sys.stderr,
            flush=True,
        )
    return absent


def run_one(
    module: str,
    only: str | tuple[str, ...] | None = None,
    tests_override: list[str] | None = None,
    timeout: int | None = None,
    budget: int = 0,
    estimate_only: bool = False,
    reuse: bool = True,
    clean: tuple[float, bool] | None = None,
    timeout_multiplier: float = TIMEOUT_MULTIPLIER,
    scope: "frozenset[str] | None" = None,
    lines: "frozenset[int] | None" = None,
) -> dict:
    """`only` is a mutant-name glob or a tuple of them, `tests_override` a hand-picked selection.

    Both exist for capture.py, where the name-substring heuristic in `tests_for` is useless — "capture"
    appears in 76 of 78 test files, so scoping buys nothing and a full-suite run per mutant is
    hopeless. For a 3,600-line module the honest unit of work is one SUBSYSTEM: mutate the clock
    functions with `--only 'capture.x__now__*'` against the four clock test files."""
    # FIRST STATEMENT, deliberately. Two earlier attempts put the first heartbeat after the scratch
    # copy and then after test discovery, and both times the caller still saw ~70 s of nothing —
    # because the guess about where the time went was wrong, twice. The only placement that cannot be
    # wrong is before anything else runs; every later phase overwrites this line.
    # `module` carries the .py suffix; `stem` does not, and the verdict heartbeat below uses `stem`.
    # Writing both under one name matters more than which: a reader polling two different paths sees
    # a phase vanish and concludes the code never ran — which is exactly what happened three times
    # while diagnosing this, each time "fixed" by moving the beat earlier for no reason.
    _stem = module[:-3] if module.endswith(".py") else module
    _prog = pathlib.Path(f"/tmp/mutate-{_stem}.progress")

    def _beat(msg: str, final: bool = False) -> None:
        """Every line carries the PID and a wall-clock stamp, and the last one says LIVE=no.

        Without those a finished run's last line is indistinguishable from a running one — a reader
        polls, sees `1231 mutants  killed=1081`, and cannot tell whether that is this run's progress or
        yesterday's leftovers. Reporting a stale file as live is worse than reporting nothing, and it is
        the same failure that had a completed run sitting unnoticed for six hours on 2026-08-04.
        """
        _prog.write_text(
            f"{_stem}  {msg}\n"
            f"  pid={os.getpid()}  updated={time.strftime('%H:%M:%S')}  "
            f"LIVE={'no' if final else 'yes'}\n"
        )

    _beat("starting — selecting tests")
    tests = tests_override or tests_for(module)
    if not tests:
        return {"module": module, "error": "no test file names this module"}
    # `clean` = a clean run the CALLER already timed for this module. mutate_diff invokes run_one once
    # per FUNCTION glob and this used to re-time the whole selection on every call — for capture.py
    # (76 of 78 test files, 936.7 s per clean run, measured 2026-09-21) five globs meant 78 minutes of
    # re-timing before a single mutant existed. That, not the functions' size, was the 98-minute
    # "Generating mutants" of #2590. Timed once by the caller, passed here; `None` keeps the old path.
    clean_sec: float
    clean_ok: bool
    if clean is None:
        _beat("timing the clean baseline suite  (mutmut not started)")
        clean_sec, clean_ok = clean_run_seconds(tests)
    else:
        clean_sec, clean_ok = clean
    cap: int
    # 🔴 THE BASELINE IS CHECKED WHATEVER THE CAP CAME FROM. `clean_ok` had exactly one consumer —
    # `budget_verdict` in the `else` below — so a caller that supplied its own `timeout` switched the
    # check off. `tools/mutate_diff.py` always supplies one (`timeout=max(1, _left)`), which means the
    # gate ran on the one path where the flag was never read. Measured 2026-10-19 on #3704: three
    # modules printed `clean run FAILED (exit 1)` and the gate still answered PASS, exit 0, "every
    # mutant on the changed functions was killed", over 14 survivors nobody saw. A red baseline fails
    # WITH every mutant applied too, and mutmut reads that as a kill — so the coverage is arithmetic.
    #
    # A guard behind a parameter the caller always sets is not a guard. This one is ahead of the
    # branch, so no caller can opt out of it, and ahead of `estimate_only` as well: an estimate
    # derived from a crashed run's elapsed time is the same unmeasured number by another name.
    if not clean_ok:
        return {"module": module, "error": f"no budget: {budget_verdict(clean_sec, clean_ok)[2]}"}
    if timeout is not None:
        cap = timeout
    else:
        bverdict, _cap, bdetail = budget_verdict(clean_sec, clean_ok)
        if bverdict != BUDGET_OK or _cap is None:
            # REFUSE rather than fall back to the floor. Taking the floor here is precisely how a
            # module gets an under-sized budget from a measurement that never happened, and then
            # reports timeouts that read as an honest result.
            return {"module": module, "error": f"no budget: {bdetail}"}
        cap = _cap
    # Heterogeneous by construction and returned as JSON; without the annotation the values join to
    # `object` and `len(plan["pruned_scratches"])` in the warning below cannot be counted.
    plan: dict[str, Any] = {
        "module": module,
        "tests": tests,
        "clean_run_sec": round(clean_sec, 2),
        "timeout_sec": cap,
        "derived": timeout is None,
        # THE SELECTION IS PART OF THE RECORD. Without it a reader of the JSON cannot tell a sweep of
        # the whole module from one scoped to a single function, and `sweep_exit_verdict` cannot name
        # the glob when the glob is what matched nothing. `None` is the honest value for "everything".
        "only": only,
    }
    if budget and clean_sec > budget:
        # LOUD, with the numbers and the way out — the mjs sibling's --budget, same reasoning: a module
        # silently skipped is indistinguishable from one that passed.
        return {
            **plan,
            "skipped": f"clean run {clean_sec:.1f}s exceeds --budget {budget}s",
            "advice": f"narrow it: --tests '{tests[0]},...' (currently {len(tests)} files), "
            f"or scope it: --only '{module[:-3]}.x_<func>__mutmut_*'",
        }
    if estimate_only:
        return {**plan, "estimate_only": True}
    # REUSE A SCRATCH WHOSE MUTANTS ARE STILL VALID. The generated mutant file is a pure function of the
    # MUTATED MODULE — mutmut copies the tests but never mutates them (`do_not_mutate = ["tests/*"]`).
    # So regenerating on a test-only change rebuilds a byte-identical 100 MB file and throws away the
    # warm .pyc with it. Measured on capture.py: 22 min per iteration became 18 s. A mutation pass is
    # many iterations of "edit a test, re-measure", so this is the difference between usable and not.
    # Keyed on the module's own hash and on the mutmut version, so neither a source change nor a pin move
    # can silently reuse stale mutants.
    import hashlib

    src_hash = hashlib.sha256((HERE / module).read_bytes()).hexdigest()[:12]
    # The SCOPE is part of the key: a scratch generated for one set of functions holds no mutant of
    # another, and a run that reused it would find nothing and have to call that a clean function.
    generator = _generator_of(VENV_PY)
    if generator is None:
        # Two unknown versions are not the same version, so this run builds a new scratch of its own.
        reuse = False
    reusable = Path(tempfile.gettempdir()) / scratch_name(module, src_hash, scope, lines, generator)
    plan["generation_scope"] = sorted(scope) if scope else None
    plan["generation_lines"] = sorted(lines) if lines else None
    # Every OTHER module is copied verbatim (imports must resolve) but only `module` is mutated.
    # ⚠️ THE COPY MUST CONTAIN EVERYTHING A TEST READS FROM DISK, not just what Python imports — and
    # enumerating that by hand is a losing game. Two baselines died proving it: test_radio_deafness
    # reads `tepna-restart.sh`, and test_webmon_endpoints serves `monitor.html`, neither of which is
    # importable and both of which I initially omitted. So copy EVERYTHING except the mutated module
    # (mutmut supplies that) and the build/venv noise. The failure mode this prevents is worse than a
    # slow copy: a baseline that fails inside mutants/ reports "not checked", and one that fails
    # SILENTLY would mark every mutant killed and hand back a meaningless 100%.
    ignore = {".venv", "mutants", "__pycache__", ".coverage", "htmlcov", module}
    extras = sorted(
        p.name + ("/" if p.is_dir() else "")
        for p in HERE.iterdir()
        if p.name not in ignore and not p.name.startswith(".coverage")
    )
    also = ", ".join(repr(x) for x in extras)
    # PRUNE THIS MODULE'S STALE SCRATCHES. Two reasons this is not optional. (1) /tmp is tmpfs on the
    # capture host — a scratch is RAM, and webmon's is 115 MB, capture's 152 MB. (2) The reuse above is
    # a CACHE, and a cache without eviction is a leak: one directory per module VERSION, so a module
    # edited ten times during a pass leaves ten. Measured 2026-08-03 before this existed: 153 orphaned
    # scratches, 2.6 GB. Everything for this module that is not the current hash goes.
    # ⚠️ AND IT PRUNES ONLY WHAT NOBODY IS USING. This loop used to delete every scratch for this
    # module that was not the current hash, unconditionally — which, with several sessions sweeping
    # the same module at different source hashes, is each of them deleting the others' live 536 MB
    # tree mid-run. The owner marker written below makes "in use" answerable; `kill -0` is by NUMERIC
    # pid read from that file (CLAUDE.md §4: never a pattern), and the start time is compared too so
    # a recycled PID cannot hold a dead scratch forever.
    pruned, held = prune_scratches(tempfile.gettempdir(), module[:-3], reusable)
    if pruned:
        plan["pruned_scratches"] = pruned
    if held:
        # Recorded AND printed: a scratch that was KEPT is the case that used to be a silent
        # deletion, and a reader watching disk fill needs to know why it is still there.
        plan["held_scratches"] = held
    # REUSE ONLY A GENERATION A RUN SAW FINISH, not merely a file that exists: a generation killed
    # mid-write leaves a truncated `mutants/<module>` that mutmut then accepts as up to date (see
    # `mutation_diff.GENERATION_COMPLETE_MARKER`). The marker is written below, on mutmut's own
    # completion line.
    if reuse and scratch_generation_reusable(reusable, module):
        scratch, work = reusable, reusable / "work"
        # REFRESH EVERY SIBLING, not just tests/. The cache key is the MUTATED MODULE's hash alone,
        # which is right for the mutants (a pure function of that module) and blind to everything else
        # in the scratch — so a change to a sibling module, a shell script, a fixture or any data file
        # does not move the key and did not get copied. The run then executed the NEW tests against the
        # OLD sibling, and the verdict can be wrong in EITHER direction: a fixed bug still reported, or
        # a fresh one not seen. Measured 2026-09-07 on `night_report.py` — three consecutive runs
        # reported a baseline failure already fixed, byte-identical each time, because the scratch's
        # `tepna-report.sh` predated the fix (`grep -c TEPNA_PYTHON`: 1 in the tree, 0 in the scratch,
        # while its refreshed `tests/` had 3).
        #
        # This subsumes the tests/-only refresh it replaces, which existed for the same reason one
        # level down: `tests/_srcscan.py` is a HELPER never named in a selection, so a scratch
        # predating it died with `ModuleNotFoundError: tests._srcscan` — which mutmut reports as
        # "Failed to collect list of tests", i.e. a beautiful, meaningless 100%.
        #
        # `extras` is the SAME list the initial copy uses, so reuse and creation cannot drift about
        # what a scratch contains — the bug above was exactly that drift. The mutated module is absent
        # from it by construction, which is what protects mutmut's generated `mutants/<module>` (835 KB
        # against the original's 15 KB) from being overwritten by the unmutated source.
        #
        # ⚠️ Copy-only: a sibling DELETED from the tree still lingers in a reused scratch. That is the
        # same class and is not handled here, because pruning unknown entries risks removing mutmut's
        # own bookkeeping; `--no-reuse` is the escape hatch until it is measured to matter.
        plan["refreshed_siblings"] = refresh_scratch(HERE, work, extras)
        plan["reused_scratch"] = str(scratch)
        # A reused scratch refreshes the root reads too — the same drift class as the siblings.
        plan["root_reads"] = staged_root_reads(HERE)
        plan["root_reads_staged"] = stage_root_reads(HERE, work, plan["root_reads"])
        plan["root_reads_absent"] = _publish_absent_root_reads(HERE, plan["root_reads"])
        # AND THE READ BACK DOWN. A staged root tool resolves `capture-host/<path>`, which the flattened
        # scratch has no answer for until these two links exist (`stage_capture_host_view`).
        plan["capture_host_view"] = stage_capture_host_view(work)
    else:
        scratch = reusable if reuse else Path(tempfile.mkdtemp(prefix=f"mut-{module[:-3]}-"))
        work = scratch / "work"
        shutil.rmtree(scratch, ignore_errors=True)
        # Copy the tree WITHOUT .venv/mutants — 7.7 MB, so this is cheaper than being clever.
        # The two phases BEFORE mutmut starts — copying the tree and running the clean baseline —
        # are ~84 s on cpap_harvest and had no signal at all, because `t0` (and therefore the verdict
        # heartbeat) starts after them. A caller watching the progress file saw nothing for that whole
        # stretch, which is precisely the window in which "starting" and "wedged" look identical.
        _beat("copying scratch tree  (mutmut not started)")
        shutil.copytree(
            HERE,
            work,
            ignore=shutil.ignore_patterns(".venv", "mutants", "__pycache__", "*.pyc", ".coverage*", "htmlcov"),
        )
        # THE COPY STOPS AT capture-host/, AND ONE TEST READS ABOVE IT. `tests/test_seam_sidecar.py`
        # opens `../ecgdex-dsp.js` (seam-bound parity with ECGDex); absent from the scratch, the baseline
        # fails and every mutant of the module reports "0 tested" (measured 2026-09-19, #2675 — and the
        # same line sits in #2581's log, hidden then by the refusal not yet existing). The set is DERIVED
        # from the tests each run, never listed by hand (`mutation_diff.staged_root_reads`, which is
        # the static derivation unioned with the traced manifest).
        plan["root_reads"] = staged_root_reads(HERE)
        plan["root_reads_staged"] = stage_root_reads(HERE, work, plan["root_reads"])
        plan["root_reads_absent"] = _publish_absent_root_reads(HERE, plan["root_reads"])
        # AND THE READ BACK DOWN. A staged root tool resolves `capture-host/<path>`, which the flattened
        # scratch has no answer for until these two links exist (`stage_capture_host_view`).
        plan["capture_host_view"] = stage_capture_host_view(work)
    # `--deselect <nodeid>` rides in the same pytest arg list as the file selection. It is appended
    # HERE rather than inside `tests_for` because that function's result is also counted as "test
    # file(s)" by `--list`, where CLI flags would corrupt the count.
    # CLAIM THE SCRATCH — before the copy and the generation, not after. Both branches above have
    # settled `scratch` by here, and this is the earliest point at which a claim is meaningful. Later
    # would leave a REUSED tree carrying its previous (now dead) owner for the whole copy, which a
    # concurrent sweep would read as abandoned and delete out from under this run — the same defect
    # in a smaller window. A fresh tree is unmarked for the few ms before this line, and unmarked
    # earns the long floor, so that window is safe by construction rather than by luck.
    # A failure to claim must not fail the run: the marker makes the prune safer, and a run that
    # cannot write it degrades to being judged as an unmarked tree, which is the cautious side.
    try:
        (scratch / SCRATCH_OWNER_FILE).write_text(
            owner_record(os.getpid(), proc_start_ticks(os.getpid()) or 0) + "\n", encoding="utf-8"
        )
    except OSError as exc:
        print(f"  ! could not claim {scratch}: {exc} — it will be judged as an unmarked tree", file=sys.stderr)

    selection = list(tests) + deselect_args()
    inherited, ini_denied = inherited_ini_options((HERE / "pyproject.toml").read_text(encoding="utf-8"))
    if ini_denied:
        print(f"  … scratch pytest config states {', '.join(ini_denied)} itself")
    (work / "pyproject.toml").write_text(
        CONFIG.format(
            source=module,
            also_copy=also,
            tests=", ".join(repr(t) for t in selection),
            timeout_multiplier=timeout_multiplier,
            inherited="\n".join(inherited),
        ),
        encoding="utf-8",
    )
    # §2 — clear mutmut's cached verdicts for this module iff the test tree changed since the scratch was
    # last run, so an added or modified killer is credited on the FIRST run rather than the second. The
    # stamp lives in the reusable scratch (keyed on src_hash), which survives the prune; on a fresh
    # scratch there is no meta yet, so this only records the current test hash for the next reuse.
    if mmeta.refresh_caches_if_tests_changed(work, module, HERE / "tests", scratch / ".tests-hash"):
        plan["invalidated_results"] = "tests changed since last run"
    # ⚠️ BYTECODE CACHING IS LOAD-BEARING HERE, and disabling it is what made capture.py unmeasurable.
    # mutmut writes ONE module holding every mutant, so capture.py's is 100 MB / 1.9 M lines. Compiling
    # that costs 429 s; with a .pyc beside it, 0.4 s (measured 2026-08-03). mutmut starts a FRESH
    # PROCESS PER MUTANT, so with PYTHONDONTWRITEBYTECODE=1 every one of them recompiled from scratch —
    # 7 197 mutants x 429 s is 36 days, which is why the audit recorded this module as sampled at 1 %.
    # The flag was there to avoid .pyc litter; the scratch is a throwaway /tmp copy, so there is nothing
    # to keep clean. Letting the first import write the cache makes every later one free.
    env = {**os.environ}
    env.pop("PYTHONDONTWRITEBYTECODE", None)
    stem = module[:-3]
    # ── MEMORY ─────────────────────────────────────────────────────────────────────────────────────
    # 🔴 THIS CHECK USED TO SIT BEHIND THE PHASE THAT FAILS, and its comment said so without noticing:
    # "The generated module exists by now" is true only on a REUSED scratch. Generation happens inside
    # the one `mutmut run` below, and the fresh-scratch copy ignores `mutants/`, so on a first run the
    # file is absent, the `except OSError` path sets 0, and `memory_refusal(0, …)` returns None for every
    # worker count. Every CI run is a fresh scratch: the guard was live only where a warm scratch exists
    # (the box) and dead on the runner it was written to protect. Absence coerced to a NEUTRAL number
    # makes a threshold unreachable instead of making it fail — §∅ at the guard layer.
    # Measured 2026-09-28 (#3202): a required job burned 180 minutes and decided ZERO mutants, and the
    # refusal it should have printed in minute one is
    #   projected peak 31.5 GB (0.52 GB of generated mutants x 15 assumed RSS factor = 7.9 GB per
    #   worker, x 4 worker(s)) exceeds the 7.0 GB cap
    # Two changes, and the size stays MEASURED rather than projected from a ratio (see below):
    #   1. a KNOWN size — from a reused scratch, or from the size this module generated last time,
    #      recorded beside the scratch — refuses BEFORE mutmut starts;
    #   2. the worker count is DERIVED from what the cap affords instead of inherited from
    #      `os.cpu_count()`, and handed to mutmut as `--max-children`. Inheriting the core count is how
    #      a 24-core rig and a 4-core hosted runner both over-committed on the same module.
    # ⚠️ AND IT IS NOT PROJECTED FROM THE SOURCE SIZE. That was the obvious fix and the ratio does not
    # hold: measured across 11 scratches on this tree, generated/source runs 21.0x (mutation_pure) to
    # 657.0x (capture.py) — a single factor would under-project capture.py tenfold or throttle every
    # small module to nothing. Generated size goes as the sum over functions of (mutants x function
    # length), which a module with a few huge functions explodes. So: measure, remember, or say UNKNOWN.
    _mutants_file = work / "mutants" / module
    _size_basis = "generated"
    try:
        _mutants_bytes = _mutants_file.stat().st_size
    except OSError:
        # Not generated yet. A SCOPED generation has no committed size: the record below measures the
        # whole module, so it would refuse a run over bytes this run never writes.
        # Otherwise fall back to what THIS module generated last time — a REMEMBERED
        # measurement, never a guess from the source. ONE place remembers: the COMMITTED record, which
        # is also the only one CI ever has, because every CI run is a fresh scratch. Without it each
        # capture.py PR spends its whole generation budget rediscovering that capture.py generates
        # 562 MB and fits nowhere.
        #
        # A host-local note beside the scratch used to stand FIRST in that order and answered in no run:
        # it dies with the scratch, and a scratch that survives carries the generated file this branch
        # has just failed to stat. The decision now sits in `mutation_diff.remembered_mutants_size`,
        # inside the coverage denominator, where tests enumerate the basis vocabulary — rather than here
        # in `tools/`, where an unreachable basis string shipped unnoticed.
        try:
            _sizes_text = (HERE / "tools" / SIZES_FILE).read_text(encoding="utf-8")
        except OSError:
            _sizes_text = ""
        _mutants_bytes, _size_basis = (
            (0, SCOPED_SIZE_UNKNOWN)
            if scope
            else remembered_mutants_size(_sizes_text, installed_generator(), module, src_hash, SIZES_FILE)
        )
    try:
        with open("/proc/meminfo", encoding="utf-8") as _fh:
            _avail = available_bytes_from_meminfo(_fh.read())
    except OSError:
        _avail = None
    _cores = os.cpu_count() or 1
    _fit = workers_that_fit(_mutants_bytes, _avail or 0)
    # 🔴 UNKNOWN MUST NOT MEAN "INHERIT THE CORE COUNT". The first cut of this fix did exactly that, which
    # kept the over-commit alive in the one branch that matters — the FIRST run on any source hash is the
    # unknown case, and that is the case #3202 was. With no size, take a small pre-stated number and say
    # so; the size this run records then protects every later run on this hash.
    _workers = min(_cores, UNKNOWN_SIZE_WORKERS) if _mutants_bytes <= 0 else min(_cores, max(1, _fit))
    plan["workers_basis"] = (
        f"unknown size → capped at {UNKNOWN_SIZE_WORKERS} (never the {_cores} cores)"
        if _mutants_bytes <= 0
        else f"memory-derived from the {_size_basis} ({_fit} fit, {_cores} cores)"
    )
    plan["workers"] = _workers
    plan["mutants_size_basis"] = _size_basis
    _why_mem = memory_refusal(_mutants_bytes, _workers, _avail or 0) if _mutants_bytes > 0 and _fit < 1 else None
    if _why_mem:
        # NOT an `error`: the caller must be able to tell "could not measure this" from "tried and
        # broke". A run that starts and gets reaped by the watchdog reports nothing at all AND takes
        # other sessions' gates with it, so the refusal is the cheaper outcome by a wide margin.
        return {
            **plan,
            "refused_memory": _why_mem,
            "mutants_bytes": _mutants_bytes,
            "workers": _workers,
            "available_bytes": _avail,
        }

    t0 = time.monotonic()
    # ⚠️ A CAP THAT IS HIT MUST STILL PRODUCE A MEASUREMENT. Before this, `timeout=` raised
    # TimeoutExpired straight out of run_one and the tool died with a traceback — so the two runs that
    # blew the cap on webmon left NOTHING behind, not even "webmon ran for an hour and got this far",
    # and webmon went into the audit as simply unmeasured. mutmut writes its results incrementally, so
    # the partial verdict is on disk and worth reading; what is not honest is presenting it as
    # complete, hence the explicit `timed_out` flag on the record.
    # STREAMED, NOT CAPTURED. mutmut prints a live counter, and `capture_output=True` swallowed it —
    # which is why a 26-minute cpap_harvest run looked identical to a wedged one, and why the runbook
    # had to record "there is no live progress" as a fact rather than a bug. It also means a run killed
    # by the cap left no trace of how far it got. Tee it to stderr (stdout stays the JSON record) and
    # keep the text for `tail`.
    timed_out, rc, buf = False, None, []
    # `--max-children` rather than mutmut's default of `os.cpu_count()`: the worker count is a MEMORY
    # decision, and it bounds GENERATION too (`create_mutants` uses the same pool).
    proc = subprocess.Popen(
        mutmut_run_argv(str(VENV_PY), HERE / "tools" / SCOPED_DRIVER, scope, _workers, only or f"{stem}.*", lines),
        cwd=work,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        env=env,
        bufsize=1,
        # 🔴 ITS OWN SESSION, so a deadline can reap the whole JOB and not just this pid. `mutmut run`
        # RE-SPAWNS ITSELF: measured 2026-09-29 reproducing #3202, the pid started here had a child of
        # the same command line, `proc.kill()` reaped only the parent, and the child was re-parented to
        # systemd and kept generating for 2 h 32 m at 19.4 GB RSS while holding the stdout it inherited.
        # `TOOL-BUILD-STANDARD` §2.3 requires the opposite ("no orphan writing to it after death"), and
        # `mutation_diff.kill_process_group` can only honour it if this child LEADS a group — otherwise
        # killpg would reach the gate itself and every sibling the caller owns. #3234 is the JS half.
        start_new_session=True,
    )
    # A PROGRESS FILE, not just a stream. Streaming to stderr only helps someone watching a terminal;
    # a run launched in the background surfaces nothing until it exits, so a 26-minute cpap_harvest run
    # is silent to the caller either way. This file is rewritten on every verdict so anyone — a person,
    # or an agent polling it — can answer "how far in, and is it moving" at any instant.
    # The de-dup set lives SEPARATELY from the counters, and that is a typing fix with a readability
    # dividend: one dict holding both ints and a set is `dict[str, object]` to mypy, so every `+= 1`,
    # every `/`, and the `.add` became an error on a structure that was perfectly correct at runtime.
    # Splitting them makes the counters a plain `dict[str, int]` and says which is which.
    seen_ids: "set[str]" = set()
    seen = {"killed": 0, "survived": 0, "timeout": 0, "n": 0}
    # A set rather than a bool because the reader runs in another thread: `_gen_done.add` from the drain
    # and `bool(_gen_done)` from the waiter need no lock, where rebinding a name would.
    _gen_done: "set[bool]" = set()
    # THE TWO PHASE BOUNDARIES THAT BRACKET THE STATS PASS, each stamped by the emitter that proves it
    # happened: mutmut's own generation line, and the first distinct mutant id. Lists for the same
    # no-lock reason as `_gen_done`, and the arithmetic is `mutation_diff.stats_pass_seconds` so it
    # sits inside the coverage floor rather than out here.
    _gen_at: "list[float]" = []
    _first_mutant_at: "list[float]" = []
    # `proc.stdout` is Optional in the stubs; it is not None here because the Popen above is
    # created with stdout=PIPE. Asserting states that rather than guarding a case that cannot arise.
    assert proc.stdout is not None

    def _on_line(line: str) -> None:  # line-buffered; mutmut rewrites one status line
        buf.append(line)
        sys.stderr.write(line)
        sys.stderr.flush()
        # COUNT DISTINCT MUTANT IDS, not verdict LINES. mutmut re-emits a killed mutant's line
        # more than once, so line-counting reported 2463 mutants for a module that has 1231 — a
        # progress figure that is confidently wrong is worse than none, because it is the number a
        # reader uses to decide whether to keep waiting. The survivor count was right by luck:
        # those are emitted once.
        # HEARTBEAT THROUGH THE SILENT PHASE. mutmut generates every mutant before running any,
        # and on cpap_harvest that phase alone is 5-6 minutes with no verdict to count — which is
        # exactly the stretch where a caller most wants to know the difference between "working"
        # and "wedged". It does print a spinner there; counting those gives the phase a pulse.
        if GENERATION_DONE_RE.search(line):
            # mutmut's own completion line, and the ONLY thing that means generation finished. Read from
            # the emitter rather than inferred from a first verdict appearing: a slow first verdict still
            # means generation is over, and #3202 proved the converse matters — that log carries this
            # line 0 times against 618 spinner lines, which is how we know it never left this phase.
            _gen_done.add(True)
            _gen_at.append(time.monotonic())
            mark_generation_complete(scratch)
            _beat(f"generation finished at {time.monotonic() - t0:.0f}s — mutants start now")
            return
        if "Generating mutants" in line:
            _beat(f"generating mutants  {time.monotonic() - t0:.0f}s elapsed  (no verdicts yet)")
            return
        for mark, key in (
            ("\N{PARTY POPPER}", "killed"),
            ("\N{DOTTED LINE FACE}", "survived"),
            ("\N{ALARM CLOCK}", "timeout"),
            ("\N{SLIGHTLY FROWNING FACE}", "survived"),
        ):
            if mark in line:
                mid = re.search(r"[\w.]+__mutmut_\d+", line)
                if not mid or mid.group(0) in seen_ids:
                    break
                seen_ids.add(mid.group(0))
                if not _first_mutant_at:
                    # The stats pass ENDS when a mutant's verdict appears, not when one is scheduled:
                    # #3238 carried 618 spinner lines and zero mutant ticks, and the elapsed time of
                    # that run is not a stats pass measurement.
                    _first_mutant_at.append(time.monotonic())
                seen[key] += 1
                seen["n"] += 1
                el = time.monotonic() - t0
                rate = seen["n"] / el if el > 0 else 0
                _beat(
                    f"{seen['n']} mutants  {el:.0f}s elapsed  {rate:.1f}/s  "
                    f"killed={seen['killed']} survived={seen['survived']} timeout={seen['timeout']}"
                )
                break

    # THE CAP IS ENFORCED HERE, NOT BY THE READ. Draining `proc.stdout` inline and only then calling
    # `proc.wait(timeout=…)` put the deadline behind the read: the iterator ends when the child closes
    # its stdout, so `wait` was reached only after the child had already exited and the timeout could
    # never fire. `stream_bounded` reads in a thread and waits here, where the deadline can fire.
    # …and GENERATION gets its own deadline inside that cap. One opaque bound cannot tell "generated,
    # then ran slowly" (UNKNOWN — part of the diff was measured) from "never finished generating"
    # (NOT_RUN — nothing was examined), and #3202 was the second wearing the first's clothes.
    _gen_cap = generation_cap_sec(cap)
    # AND THE SIGNAL GETS PASSED DOWN. `start_new_session=True` above is what lets the deadline reap the
    # whole job; it also takes mutmut out of THIS process's group, so a runner's job-timeout kill would
    # no longer reach it. Handing the signal on keeps both properties (see `reap_group_on_signal`).
    with reap_group_on_signal(proc):
        rc, timed_out, gen_timed_out = stream_bounded(
            proc, cap, _on_line, t0=t0, phase_cap_sec=_gen_cap, phase_done=lambda: bool(_gen_done)
        )
    if proc.stdout:
        proc.stdout.close()
    tail = "".join(buf)[-2000:]
    elapsed = time.monotonic() - t0
    # THE THIRD PHASE IS A PHASE TOO, and its bound must produce a record like the other two. This was
    # `subprocess.run(..., timeout=300)`: bounded, but the TimeoutExpired was UNCAUGHT, so it propagated
    # out of run_one and took the whole record with it — the same "a cap that is hit must still produce a
    # measurement" defect the wall cap above was fixed for, one statement later. Worse on CPython: on
    # timeout `run()` kills the child and then calls `communicate()` with NO timeout, so a grandchild
    # holding the pipe (mutmut's shape, measured above) makes the cleanup itself unbounded.
    # Streaming it through the same reaper fixes both: one bound, a group kill, and a `phase: results`
    # NOT_RUN instead of a traceback. The mutants' own verdicts are on disk either way; what this phase
    # produces is the READING of them, and an unread results pass decided nothing.
    _res_buf: list[str] = []
    res_proc = subprocess.Popen(
        [str(VENV_PY), "-m", "mutmut", "results"],
        cwd=work,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        env=env,
        bufsize=1,
        start_new_session=True,
    )
    with reap_group_on_signal(res_proc):
        _res_rc, res_timed_out, _ = stream_bounded(res_proc, RESULTS_CAP_SEC, _res_buf.append)
    if res_proc.stdout:
        res_proc.stdout.close()
    _results_text = "".join(_res_buf)
    # ⚠️ THE SCRATCH ID IS PART OF THE RESULT, because MUTANT IDS ARE ONLY COMPARABLE WITHIN ONE
    # GENERATION. mutmut numbers mutants positionally per function, so `x_f__mutmut_34` in one scratch
    # and another are the same NAME and not necessarily the same MUTATION. Diffing survivor sets across
    # generations silently produces fabricated deltas: on 2026-08-03 that reported "14 regressions" in
    # run_polar that did not exist — the baseline scratch had been deleted by this tool's own pruning
    # and the comparison was against a different generation. Record it so a reader can check, and warn
    # loudly when a prune destroyed something a previous run may have measured against.
    out = {
        **plan,
        "rc": rc,
        "elapsed_sec": round(elapsed, 1),
        "timed_out": timed_out,
        "scratch_id": scratch.name,
        "mutant_generation": src_hash,
        "generation_finished": bool(_gen_done),
        "generation_cap_sec": round(_gen_cap, 1),
        # `None` unless BOTH boundaries were observed — the measurement `--record-prework` writes and
        # the pre-work bound reads. An unobserved phase is absent here, never the elapsed time.
        "stats_sec": stats_pass_seconds(
            _gen_at[0] if _gen_at else None, _first_mutant_at[0] if _first_mutant_at else None
        ),
        "results": _results_text,
        "tail": tail,
        "work": str(work),
    }
    # MEASURE WHAT THIS RUN GENERATED. The committed record is the one memory that carries it forward,
    # and `--record-sizes` writes it; `size_record_refusal` gates that write AT THE MERGE, where the
    # operator who asked for a record also reads the refusal's reason. A generation killed at its phase
    # cap leaves a figure nobody can tell from a whole one, and §∅ keeps that absence there, once.
    try:
        out["mutants_bytes"] = _mutants_file.stat().st_size
    except OSError:
        pass  # deliberate: an absent generated file is an absent size, which the record names as absence
    # THE REDUCTION IS READ BACK, never assumed. `_gen_done` is the condition because a file cut off
    # mid-write breaks no promise about its scope: the generation refusal below already names that run.
    if scope and _gen_done:
        try:
            _why_scope = scope_violation(_mutants_file.read_text(encoding="utf-8"), scope)
        except OSError as exc:
            _why_scope = f"the generated file could not be read back: {exc}"
        if _why_scope:
            out["error"] = f"scoped generation broke its promise — {_why_scope}"
    if res_timed_out:
        # Ordered BEFORE the generation reason only in the record, not in priority: the two cannot both
        # be true (a run killed in generation never reaches this pass), and the gate reads whichever is
        # present. Both mean NOT_RUN; they differ in which phase to make smaller.
        out["results_timed_out"] = results_timeout_reason(RESULTS_CAP_SEC, out.get("mutants_bytes", 0))
    if gen_timed_out:
        # NOT `partial`, and not a verdict on the diff: nothing was examined. This is the #3202 case, and
        # it now says so in the record the gate reads instead of looking like a slow mutation pass.
        out["generation_timed_out"] = generation_timeout_reason(_gen_cap, elapsed, out.get("mutants_bytes", 0))
    _beat(f"FINISHED  rc={rc}  {round(elapsed, 1)}s  generated={bool(_gen_done)}", final=True)
    if plan.get("pruned_scratches"):
        out["WARNING"] = (
            f"pruned {len(plan['pruned_scratches'])} older scratch(es) for this module: "
            f"{plan['pruned_scratches']}. Survivor IDs from those runs are NOT comparable with this "
            f"one — mutant numbering is positional per generation. Re-measure the baseline."
        )
    if timed_out:
        out["partial"] = (
            "PARTIAL — the cap was hit, so the counts below cover only the mutants that "
            "finished. Do not read an unrun mutant as a survivor."
        )
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Mutation audit for capture-host (audit tool, not a gate)")
    ap.add_argument("modules", nargs="*", help="module names, with or without .py")
    ap.add_argument("--list", action="store_true", help="list mutatable modules and their test files")
    ap.add_argument("--only", default=None, help="mutant-name glob, e.g. 'capture.x__now__*'")
    ap.add_argument(
        "--scoped",
        action="store_true",
        help="generate mutants for the one function --only names, and for no other (needs --only "
        "'<module>.<function>__mutmut_*'; a wildcard inside the function name is refused)",
    )
    ap.add_argument("--tests", default=None, help="comma-separated test files, overriding the heuristic")
    ap.add_argument(
        "--timeout",
        type=int,
        default=None,
        help="seconds per module; default is DERIVED from the module's own clean run "
        "(300x, floor 1800) instead of a flat number that fits nothing",
    )
    ap.add_argument(
        "--budget", type=int, default=0, help="skip a module whose clean run exceeds this many seconds, loudly"
    )
    ap.add_argument(
        "--no-reuse", action="store_true", help="rebuild the scratch even when the module's mutants are still valid"
    )
    ap.add_argument(
        "--estimate", action="store_true", help="time the clean run and print what the module will cost, then stop"
    )
    ap.add_argument(
        "--record-sizes",
        action="store_true",
        help=f"merge each run's generated-mutants size into tools/{SIZES_FILE}, the committed "
        f"record CI reads on its always-fresh scratch. Off by default, so an ordinary "
        f"run never dirties the tree",
    )
    ap.add_argument(
        "--record-prework",
        action="store_true",
        help=f"merge each run's MEASURED stats pass into tools/{PREWORK_RECORD_FILE}, the committed "
        f"record the diff-scoped gate's pre-work bound reads. Off by default, on the same terms as "
        f"--record-sizes; a run that never reached a mutant records nothing",
    )
    ap.add_argument(
        "--verdict-sample",
        action="store_true",
        help="print one synthetic tepna.verdict/1 object built by the real builder and exit (the "
        "adoption gate reads this — it runs no mutant and needs no venv)",
    )
    a = ap.parse_args(argv)
    if a.verdict_sample:
        # SYNTHETIC BY THE REAL BUILDER: two modules examined, both decided. A sample assembled by
        # hand would pass the adoption gate while the production path emitted something else.
        print(
            json.dumps(
                VD.make(
                    gate=SWEEP_GATE,
                    criterion=SWEEP_CRITERION,
                    tool="capture-host/tools/mutate.py",
                    **sweep_verdict_fields(
                        [{"module": "nightqc.py", "rc": 0}, {"module": "capture.py", "rc": 0}],
                        [],
                    ),
                ),
                indent=1,
            )
        )
        return 0
    if a.list:
        for m in modules():
            print(f"{m:24s} {len(tests_for(m))} test file(s)")
        return 0
    targets = [m if m.endswith(".py") else m + ".py" for m in a.modules]
    if a.record_sizes or a.record_prework:
        # ∅ REFUSE BEFORE THE CAMPAIGN. Both record flags stamp `installed_generator()`, and the write
        # itself refuses only an UNNAMEABLE generator. A venv behind the pin names one, so the entry
        # lands looking measured and reads ABSENT to every correctly-pinned reader. Checked here rather
        # than at the write so a caller learns it in a second, not after hours of generation that
        # record nothing.
        _refusal = generator_pin_refusal(installed_generator(), pinned_generator(_dev_requirements_text()))
        if _refusal:
            print(f"refusing to record: {_refusal}", file=sys.stderr, flush=True)
            return 2
    scope = None
    if a.scoped:
        fn = scoped_function_of_glob(a.only)
        if fn is None or a.record_sizes or a.record_prework:
            print(
                "refusing --scoped: it needs --only '<module>.<function>__mutmut_*' with no wildcard in "
                "the function name, and neither --record-* flag (those records measure a whole module)",
                file=sys.stderr,
                flush=True,
            )
            return 2
        scope = frozenset({fn})
    records: list[dict[str, Any]] = []
    for m in targets:
        print(f"\n=== {m} ===", flush=True)
        r = run_one(
            m,
            only=a.only,
            timeout=a.timeout,
            budget=a.budget,
            estimate_only=a.estimate,
            reuse=not a.no_reuse,
            tests_override=[x.strip() for x in a.tests.split(",")] if a.tests else None,
            scope=scope,
        )
        records.append(r)
        if a.record_sizes:
            _why_size = size_record_refusal(r)
            if _why_size:
                # ∅ NAME THE REFUSAL. A silent non-write reads as a recorded size to an operator
                # who asked for one, and the next run spends its whole budget rediscovering it.
                print(f"  did not record a size for {m}: {_why_size}", flush=True)
            else:
                # Written only on request: the record is committed, so an ordinary run must not dirty the
                # tree. The measurement is whatever the generator actually wrote, keyed to the source hash
                # this run generated FROM — never carried across hashes.
                _sf = HERE / "tools" / SIZES_FILE
                _sf.write_text(
                    merge_mutants_size(
                        _sf.read_text(encoding="utf-8") if _sf.exists() else "",
                        m,
                        r["mutant_generation"],
                        r["mutants_bytes"],
                        time.strftime("%Y-%m-%d"),
                        platform.node(),
                        installed_generator(),
                    ),
                    encoding="utf-8",
                )
                print(
                    f"  recorded {r['mutants_bytes']} bytes for {m}@{r['mutant_generation']} in tools/{SIZES_FILE}",
                    flush=True,
                )
        if a.record_prework and (_absent := [k for k in ("stats_sec", "clean_run_sec", "tests") if not r.get(k)]):
            print(f"  NOT recorded: no prework entry for {m}, the run gave no {', '.join(_absent)}", flush=True)
        if a.record_prework and r.get("stats_sec") and r.get("clean_run_sec") and r.get("tests"):
            # Keyed to the SELECTION this run actually used, and written only when the run observed
            # both phase boundaries: a run killed in generation has `stats_sec` None and records
            # nothing, which is the absence the gate is meant to report.
            _sel = selection_hash(r["tests"])
            _pf = HERE / "tools" / PREWORK_RECORD_FILE
            _pf.write_text(
                merge_prework(
                    _pf.read_text(encoding="utf-8") if _pf.exists() else "",
                    m,
                    _sel,
                    r["stats_sec"],
                    r["clean_run_sec"],
                    time.strftime("%Y-%m-%d"),
                    platform.node(),
                    installed_generator(),
                ),
                encoding="utf-8",
            )
            print(
                f"  recorded a {r['stats_sec']:.1f}s stats pass for {m}@{_sel} in tools/{PREWORK_RECORD_FILE}",
                flush=True,
            )
        # ⚠️ THE VERDICT FIELDS COME FIRST AND ARE NEVER TRUNCATED. This used to be a flat
        # `json.dumps(...)[:1600]`, and on capture.py — whose plan lists 95 test files — the 1600 chars
        # were spent on the test list, so `rc`, `elapsed_sec` and `timed_out` were CUT OFF ENTIRELY.
        # Those are exactly the fields §1 of the runbook tells you to check, and a signal-killed run
        # (rc -15, timed_out false) or a failed one is unreadable without them. Measured 2026-08-03: an
        # rc guard reported "FAILED rc=" on a run that had in fact succeeded. Verdict first, then the
        # bulky plan, and the truncation only ever eats the tail.
        # The estimate fields belong here too: `--estimate` has no rc, so listing only run fields left
        # a useless `{"module": ...}` at the top and demoted the numbers the flag exists to print.
        verdict = {
            k: r[k]
            for k in (
                "module",
                "rc",
                "elapsed_sec",
                "timed_out",
                "partial",
                "skipped",
                "error",
                "estimate_only",
                "clean_run_sec",
                "timeout_sec",
                "derived",
                "advice",
                "reused_scratch",
                "scratch_id",
                "mutant_generation",
                "root_reads_absent",
                "WARNING",
                "work",
            )
            if k in r
        }
        print(json.dumps(verdict, indent=2), flush=True)
        rest = {k: v for k, v in r.items() if k not in verdict and k != "results"}
        if rest:
            print(json.dumps(rest, indent=2)[:1600], flush=True)
        print(r.get("results", "")[:4000], flush=True)
    # A skip is not a pass — and neither is a run mutmut refused, a cap that was hit, or a results
    # pass that was never read. This used to be `1 if skipped else 0`, which made the skip count the
    # ONLY fact reaching the exit code while the comment claimed the timed-out case too. The decision
    # lives in `mutation_sweep.sweep_exit_verdict` for this file's own stated reason: `tools/` is
    # outside the coverage denominator, and an exit code that can be WRONG rather than loud belongs
    # inside it. The reasons are printed, because a bare non-zero exit sends the reader to the tail.
    #
    # ⚠️ THE PREFIX DELIBERATELY CARRIES NO DECISION WORD, and it keeps that property now that the
    # object is here. The first wording was `NO VERDICT`, which made the old `word-only` adoption claim
    # false and redded `checkWordOnlyClaim` — correctly, since that check reads the source and never
    # the reason text. What the line owes its reader is which PHASE decided nothing, and that needs
    # none of the contract's status words. The status words now belong to the object below.
    #
    # ADOPTED 2026-10-19 (residue `2026-10-19-mutate-sweep-prints-nothing-decided-with-no-verdict-object`,
    # promised in #3684's body). ONE read of the records feeds both surfaces: `sweep_exit_verdict`
    # returns the exit code and the reasons, the prose prints the reasons, and `sweep_verdict_fields`
    # turns the same two into the object's status, population and reason. A second read could part
    # from the first, and a verdict disagreeing with the prose beside it is worse than either alone.
    code, reasons = sweep_exit_verdict(records)
    for why in reasons:
        print(f"NOTHING DECIDED  {why}", flush=True)
    print(
        json.dumps(
            VD.make(
                gate=SWEEP_GATE,
                criterion=SWEEP_CRITERION,
                tool="capture-host/tools/mutate.py",
                **sweep_verdict_fields(records, reasons),
            ),
            indent=1,
        ),
        flush=True,
    )
    return code


if __name__ == "__main__":
    raise SystemExit(main())
