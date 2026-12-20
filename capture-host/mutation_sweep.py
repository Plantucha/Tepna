# tepna-capture — mutation_sweep.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The DECISION LOGIC behind `tools/mutate.py`, split out so it sits inside the coverage floor.

Third of the family, after `mutation_triage.py` and `mutation_diff.py`, and for the identical house
reason: `tools/` is outside the coverage denominator until something imports it, which is fine for
`glob`/`subprocess`/`argparse`/IO and NOT fine for logic that can return a WRONG ANSWER rather than
failing loudly. Both functions here decide what a mutation sweep MEASURES, and a wrong answer in
either direction manufactures work or hides it.

🔴 THE BUDGET DEFECT THIS FILE EXISTS TO CLOSE. `tools/mutate.py`'s `clean_run_seconds` timed a
`subprocess.run(... pytest ...)` and returned the elapsed seconds WITHOUT EVER READING ITS RETURN
CODE. A clean run that fails instantly — a collection error, a bad path, a missing plugin — takes
~0.2 s, so the budget derived from it collapses to the 1800 s floor. For a module whose real clean run
is 21.5 s that is 6450 s of budget silently becoming 1800.

That is exactly the failure `budget_for`'s own docstring confesses to ("webmon exceeded the
per-module timeout twice and stayed the one unmeasured module in the audit") — but one level BELOW
where the docstring looked. It blamed the flat 3600 cap; the flat cap was replaced, and the same
outcome remains reachable whenever the measurement itself fails, because **the elapsed time of a
crashed run is still a well-formed float**. A failed measurement is indistinguishable from a fast one.

⚠️ THERE IS DELIBERATELY NO `budget_for(sec) -> int` CONVENIENCE WRAPPER. One was written and then
deleted the same hour, because `find_unwired` correctly reported it as referenced only by its own
tests: the tool needs the REFUSAL, so it calls `budget_verdict`, and nothing else called the int
form. It had been justified as "back-compat" — reasoning carried over from `mutation_diff`, where
`is_string_only` genuinely predated the split and had real callers. This module is NEW; there was no
legacy caller to be compatible with, so the wrapper was a function kept alive by its own tests.

⚠️ THE SAFE DIRECTION HERE IS REFUSAL, NOT A FLOOR. A too-LARGE budget only wastes wall-clock; a
too-small one turns real survivors into timeouts and leaves a module unmeasured while the sweep
reports normally. So an unverified measurement REFUSES rather than quietly taking the floor.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from typing import Any

__all__ = [
    "SOURCE_SCANNING_TESTS",
    "select_tests",
    "inherited_ini_options",
    "INI_NOT_INHERITED",
    "deselect_args",
    "deselect_notes",
    "DESELECTED_TESTS",
    "budget_verdict",
    "BUDGET_OK",
    "BUDGET_REFUSED",
    "NO_MATCH_ASSERTION",
    "sweep_exit_verdict",
    "sweep_verdict_fields",
    "SWEEP_GATE",
    "SWEEP_CRITERION",
]

SWEEP_GATE = "mutate-sweep"

# PRE-STATED, and a module constant for the reason verdict.py's header gives: a criterion written
# beside the measurement it judges is a target. It counts MODULES THAT DECIDED NOTHING, which is the
# same sum `sweep_exit_verdict` exits non-zero on — one rule, read once, printed twice.
SWEEP_CRITERION = {
    "name": "undecided_modules",
    "threshold": 0,
    "unit": "modules",
    "direction": "lte",
}

BUDGET_OK = "ok"
BUDGET_REFUSED = "refused"

# Excluded because mutmut 3 generates ONE file holding every mutant inline and dispatches at runtime,
# so a test that greps SOURCE sees all of them at once. test_no_deprecated_apis.py scans for bleak's
# deprecated bare `adapter` kwarg, and mutmut's `"bluez"` -> `"BLUEZ"` mutation trips it on every run
# including the baseline — which mutmut reports as "not checked" for the whole module. The test is
# right about real source; it simply cannot be asked about generated source.
#
# ⚠️ THE COST IS A FALSE SURVIVOR, and it is worth naming because the exclusion is invisible in the
# output: a mutant killed ONLY by an excluded test is reported as SURVIVING. That is manufactured
# work — someone is sent to write a test for a mutant that is already dead — which is the same harm
# as `mutation_triage`'s false REACHABLE. `select_tests` therefore returns the exclusions it applied
# so the caller can say so, rather than dropping them silently.
# An entry is EITHER a file path (the whole file is dropped from the selection) OR a pytest node id
# `path::test_name` (the file still runs; that one test is deselected). Node-id granularity exists
# because the fatal test can live in the module's PRIMARY test file, where dropping the file would
# gut the selection: `test_capture_runners.py` holds ~280 of capture.py's tests and one that cannot
# survive mutation.
#
# ⚠️ IT IS THE WHOLE-MODULE SCAN THAT IS FATAL, NOT SOURCE-SCANNING GENERALLY — worth knowing before
# adding an entry. `inspect.getsource(capture)` returns every mutant at once, so a test counting an
# occurrence sees 112 where real source has 1. The same file's two FUNCTION-level scans
# (`inspect.getsource(capture.auto_sync_clock)`, `…polar_offline_op`) pass fine and must stay. Six
# test files use `inspect.getsource`; only the module-level form breaks.
#
# A node-id entry loses no mutant-killing power when the test is a source-STRUCTURE assertion — it
# counts call sites, so under generated source it kills nothing anyway. It still runs in the normal
# suite, where it is a valid gate.
SOURCE_SCANNING_TESTS = frozenset({"tests/test_no_deprecated_apis.py"})

# Node-id exclusions, mapped to THE MODULE EACH ONE SCANS. The mapping is not decoration: the
# deselection is applied to every run (harmless — pytest ignores a `--deselect` it does not collect,
# and a test that greps `capture` cannot kill an `alerts` mutant), but the "reads as SURVIVING" note
# is only true for the module the test actually scans. Reporting it for the other 22 modules whose
# selection happens to include this file would manufacture exactly the false risk that
# `mutation_triage`'s false REACHABLE does — someone sent to write a test for a mutant that was never
# at stake.
# ⚠️ A SOURCE SCAN DOES NOT BELONG HERE — route it through `tests/_srcscan.module_source()` instead,
# which skips only that test on a generated file and keeps its mutant-killing power on real source.
# Deselecting is the blunter tool: it drops the test everywhere, including where it works. This table
# is for tests that CANNOT be made mutation-safe that way (a git query about the real repo, a frame
# introspection whose frame is mutmut's trampoline).
#
# The value is THE MODULE WHOSE MUTANT THIS EXCLUSION COULD COST, or None when the test kills no
# source mutant anywhere — an assertion about a file mode or a repo fact cannot be broken by mutating
# a function, so "reads as SURVIVING" would be a false warning rather than an honest one.
DESELECTED_TESTS: dict[str, str | None] = {
    # shells out to `git ls-files -s` for the committed file mode. The scratch tree is a COPY, not a
    # repo, so this cannot pass there — and the test deliberately refuses to skip ("an unverifiable
    # mode is the gap itself"), which is correct in CI and fatal here. It asserts a file mode, so it
    # kills no mutant: None.
    "tests/test_check_script.py::test_check_sh_is_executable_and_shebanged": None,
    # same git-in-the-scratch-tree shape: `git -C HERE ls-files -s` for the committed exec bit. The
    # file's OTHER git tests clone their own repo into a tmpdir and are fine anywhere; only this one
    # asks about the tree it is running in. Asserts a file mode, so it kills no mutant: None.
    "tests/test_vigil_update.py::test_a_unit_that_directly_execs_a_repo_script_requires_the_exec_bit": None,
    # holds the fixture registry equal to the files under `tests/`. The scratch stager puts each repo-root
    # read beside the suite as well (`tests/../..`-shaped reads resolve there), so the scratch's `tests/`
    # holds `dex-tests.js`, which the registry rightly does not list. It compares two file lists, so it
    # kills no mutant: None. Measured 2026-12-20: it stopped the stats pass of `capture.py` on its own.
    "tests/test_fixture_provenance.py::test_the_registry_EQUALS_the_tree": None,
    # reads `coro.cr_frame.f_locals` to prove a documented config key is threaded into the call. Under
    # mutation the coroutine is mutmut's dispatch trampoline, whose frame locals are not the real
    # function's, so the lookup raises KeyError. Unlike the two above this DOES exercise capture.py
    # behaviour, so the cost is real and gets reported.
    "tests/test_cpap_spool_wire.py::test_every_documented_spool_pull_key_is_actually_READ": "capture.py",
}


def deselect_args(deselected: dict[str, str] | None = None) -> list[str]:
    """`--deselect <nodeid>` pytest args for every node-id exclusion. Pure.

    File-path entries are handled by `select_tests`, which simply does not keep them. Node ids cannot
    be handled that way — the file must still run — so they become explicit pytest deselections.
    Sorted so the emitted config is stable across runs.
    """
    d = DESELECTED_TESTS if deselected is None else deselected
    out: list[str] = []
    for nodeid in sorted(d):
        out += ["--deselect", nodeid]
    return out


def deselect_notes(module: str, kept: list[str], deselected: dict[str, str | None] | None = None) -> list[str]:
    """Node ids worth REPORTING for `module` — those whose file is in the selection AND whose
    exclusion could actually cost a mutant here. Pure.

    Scoped deliberately, twice over. The deselection itself is global; the cost it carries is not.
    A `None` scope reports nowhere, because a test that kills no mutant costs nothing to exclude and
    warning about it manufactures the same false work as a false REACHABLE.
    """
    d = DESELECTED_TESTS if deselected is None else deselected
    # `split("::")[0]` — the FILE part of a node id, however many `::` it carries. No maxsplit: taking
    # [0] makes any maxsplit inert, so passing one adds a parameter that cannot change the result and
    # cannot be tested. It must be `split`, never `rsplit`: a class-based id (`f.py::C::test_m`) would
    # rsplit to `f.py::C`, which matches no entry in `kept`, and the note would silently go missing.
    return sorted(
        n for n, scanned in d.items() if scanned is not None and scanned == module and n.split("::")[0] in kept
    )


def select_tests(
    candidates: list[tuple[str, str]], stem: str, excluded: frozenset[str] = SOURCE_SCANNING_TESTS
) -> tuple[list[str], list[str]]:
    """Which test files to run for `stem`, and which were EXCLUDED. Pure.

    `candidates` is `[(path, text)]` — the read is plumbing and stays in the tool, exactly as
    `functions_covering` takes source text rather than a Path.

    Selection is "every test file that names the module", not `test_<stem>.py` alone: the narrow form
    is faster and INFLATES the survivor count, because a mutant killed only by a differently-named
    test reads as surviving. Own-name file first so the most relevant failures surface earliest.

    Returns the exclusions alongside the selection so a caller can report them. Dropping them silently
    is how an excluded test becomes an invisible source of false survivors.

    Only FILE-path exclusions act here. A node id (`path::test`) never equals a candidate path, so the
    file stays selected — which is the point: `deselect_args` drops that one test instead."""
    files_excluded = {e for e in excluded if "::" not in e}
    found = [p for p, text in candidates if stem in text]
    kept = [p for p in found if p not in files_excluded]
    dropped = [p for p in found if p in files_excluded]
    own = f"tests/test_{stem}.py"
    if own in kept:
        kept.remove(own)
        kept.insert(0, own)
    return kept, dropped


# Keys the scratch tree must NOT inherit from the real `[tool.pytest.ini_options]`, each one because
# it changes what the run MEASURES rather than merely differing. `testpaths` is restated by the
# scratch config itself. `addopts` would carry flags the sweep must choose for itself — `--cov` above
# all, which makes every mutant pay for coverage it is not judged on.
#
# ⚠️ IT IS A DENYLIST, so an UNKNOWN key is INHERITED. That is the cautious direction here, and it is
# the opposite of a selection rule: a pytest setting nobody listed above is far more likely to be a
# rule the suite ASSERTS ON than a measurement hazard, and a scratch tree that silently runs under
# different rules than the real suite is what this function exists to stop.
INI_NOT_INHERITED = frozenset({"testpaths", "addopts"})

_INI_KEY = re.compile(r"\s*([A-Za-z_][A-Za-z0-9_.-]*)\s*=")


def inherited_ini_options(pyproject_text: str) -> tuple[list[str], list[str]]:
    """The `[tool.pytest.ini_options]` lines a mutation scratch tree must carry, and the keys dropped.

    Pure, and it takes the TEXT for the same reason `select_tests` does: the read is plumbing.

    🔴 THE DEFECT THIS CLOSES. `tools/mutate.py` wrote the scratch `pyproject.toml` from a literal
    template carrying `testpaths` alone, so the mutation run obeyed none of the real suite's pytest
    rules. Measured 2026-11-03 on the first PR to mutate `nightqc.py` after the asyncio-policy
    tripwire landed (#4175): the real config pins `filterwarnings`, the scratch config did not carry
    it, and `tests/test_pytest_config.py` — selected for that module because its docstring happens to
    name it — FAILED inside the scratch. A failing test in the stats pass means zero mutants tested,
    so `mutate_diff` refused with exit 2 and verdict `NOT_RUN`. The red was the gate reporting that it
    could not look, and no survivor existed.

    The same absence is a measurement hole even when nothing asserts on it: a mutant that reintroduces
    a deprecated call cannot be killed by a filter the scratch tree does not have, and 40
    `PytestUnknownMarkWarning` lines in that run were the `markers` table absent for the same reason.

    Comment-only and blank lines are dropped (they carry no rule), a bracketed multi-line value is
    kept whole, and the scan stops at the next section header. A value continued WITHOUT brackets is
    not a shape this config uses and would not survive the scan — keep one on a single line.
    """
    kept: list[str] = []
    denied: list[str] = []
    in_section = False
    keeping = False
    depth = 0
    for line in pyproject_text.splitlines():
        stripped = line.strip()
        if depth == 0 and stripped.startswith("[") and stripped.endswith("]") and "=" not in stripped:
            in_section = stripped == "[tool.pytest.ini_options]"
            continue
        if not in_section:
            continue
        if depth == 0:
            found = _INI_KEY.match(line)
            if found is None:
                continue
            keeping = found.group(1) not in INI_NOT_INHERITED
            if not keeping:
                denied.append(found.group(1))
        if keeping:
            kept.append(line)
        depth += line.count("[") - line.count("]")
    return kept, denied


def budget_verdict(clean_sec: float, measured_ok: bool) -> tuple[str, int | None, str]:
    """Seconds to allow one module — or a REFUSAL. Returns `(verdict, budget, detail)`.

    `measured_ok` is the caller's answer to "did the clean run actually run?", i.e. its return code.
    Passing True on an unchecked subprocess is the defect this exists to prevent, so the parameter is
    REQUIRED rather than defaulted — a caller must state the fact, not inherit an optimistic default.

    300x the clean run, floor 1800 s: mutmut tests each mutant against only the tests covering the
    mutated function, so per-mutant cost is a fraction of the full selection and the multiplier is
    dominated by mutant COUNT (~2-3 per statement here). Slower than that is not slow, it is stuck."""
    if not measured_ok:
        return BUDGET_REFUSED, None, "the clean run did not pass, so its duration measures nothing"
    if clean_sec <= 0:
        return BUDGET_REFUSED, None, f"implausible clean-run duration {clean_sec!r}"
    return BUDGET_OK, max(1800, int(clean_sec * 300)), f"300x the {clean_sec:.2f}s clean run"


# mutmut's own words when a `--only` filter selects nothing. Matched as a SUBSTRING of the run tail,
# because it arrives as an `AssertionError` traceback and the surrounding frames move between
# versions. It is the one signal that separates "the glob is wrong" from "mutmut failed", and without
# it the two are the same non-zero return code.
NO_MATCH_ASSERTION = "Filtered for specific mutants, but nothing matches"


def sweep_exit_verdict(records: Sequence[Mapping[str, Any]]) -> tuple[int, list[str]]:
    """The sweep's EXIT CODE, read from the records it produced. Returns `(code, reasons)`.

    🔴 THE DEFECT THIS EXISTS TO CLOSE. `tools/mutate.py main()` ended `return 1 if skipped else 0`,
    so the skip count was the only fact that reached the exit code. Every other way a run can decide
    nothing — mutmut exiting non-zero, the wall cap, the generation cap, the unread results pass, an
    absent return code — exited 0. Measured 2026-10-18: a `--only` glob matching no mutant put
    `"rc": 1` in the JSON, printed a full `mutmut results` listing where every line read `not
    checked`, and exited 0 over a 128 s run. The tail looked like a finished sweep and the shell
    agreed with it.

    The comment above that return already claimed the opposite property — "the same reason the tool
    refuses to report a timed-out module as complete" — while a timed-out module exited 0. A comment
    asserting an invariant the code does not hold is worth more than a missing comment only if
    something checks it, so the check is here, inside the coverage floor, and the tool calls it.

    ⚠️ A SURVIVOR IS NOT A FAILURE. This is an audit tool (`tools/mutate.py` says so in its header):
    surviving mutants are its normal output and exit 0. What exits non-zero is a run that decided
    nothing — the §4b family, success reported about something never examined. `--estimate` owes no
    verdict and is exempt by the same rule: it prints a cost and stops.

    Reasons are ordered by PHASE, earliest first, and one record contributes at most one reason: a
    generation that never finished also has a non-zero return code, and naming the later symptom
    sends the reader to the wrong phase."""
    if not records:
        # THE SAME FAMILY AS THE GLOB, one level up: `mutate.py` takes `modules` as `nargs="*"`, so a
        # sweep naming no module printed nothing, examined nothing and exited 0. `--list` returns
        # before this, because listing IS its whole job.
        return 1, ["no module was examined — name at least one module, or use --list"]
    reasons: list[str] = []
    for r in records:
        mod = str(r.get("module", "?"))
        if r.get("estimate_only"):
            continue
        err = r.get("error")
        if err:
            reasons.append(f"{mod}: the run never started — {err}")
            continue
        skipped = r.get("skipped")
        if skipped:
            reasons.append(f"{mod}: skipped — {skipped}. A skip is not a pass")
            continue
        if r.get("generation_timed_out"):
            reasons.append(f"{mod}: nothing was examined — mutant generation hit its own cap")
            continue
        if r.get("results_timed_out"):
            reasons.append(f"{mod}: the mutants' verdicts were never read — the results pass hit its cap")
            continue
        if r.get("timed_out"):
            reasons.append(f"{mod}: PARTIAL — the wall cap was hit, so unfinished mutants have no verdict")
            continue
        rc = r.get("rc")
        if rc is None:
            reasons.append(f"{mod}: no return code was recorded, so nothing says the run finished")
            continue
        if rc != 0:
            detail = f"{mod}: mutmut exited {rc}"
            only = r.get("only")
            if only and NO_MATCH_ASSERTION in str(r.get("tail") or ""):
                detail += (
                    f" — the --only glob {only!r} matched no mutant. mutmut 3.x names a method's "
                    "mutants module.x\u01c1Class\u01c1method__mutmut_N, never Class_method"
                )
            elif only:
                detail += f" — the selection was --only {only!r}"
            reasons.append(detail)
    return (1 if reasons else 0), reasons


def sweep_verdict_fields(records: Sequence[Mapping[str, Any]], reasons: Sequence[str]) -> dict[str, Any]:
    """The sweep's `tepna.verdict/1` FIELDS, over the records it produced. Pure — `verdict.make` adds
    the sha and the instant, and validates the object this fills in.

    🔴 WHY THE CALLER PASSES `reasons` RATHER THAN THE OBJECT RE-DERIVING THEM. The tool prints one
    `NOTHING DECIDED <why>` line per reason and then emits this object. Two reads of the same records
    can part — a later edit to one path, a records list mutated between calls — and the failure mode
    is an object disagreeing with the prose beside it, which is worse than either alone. So the
    reasons are read ONCE, by `sweep_exit_verdict`, and both surfaces spend that one read.

    ⚠️ FAIL IS REACHABLE FROM NOTHING HERE, deliberately. `tools/mutate.py` is an audit: surviving
    mutants are its normal output and its documented exit 0. What this object judges is whether the
    sweep DECIDED — and a module whose generation timed out, whose results pass was never read or
    whose mutmut exited non-zero asserts nothing about that module's tests. That is `UNKNOWN` under
    the contract, never `FAIL`, which would claim the module was measured and found wanting.

    The two zero-population statuses are the ones the contract separates, and the phase that declined
    decides which:

    · `NOT_RUN` — no record at all. The run examined nothing and meant to (§🧾: `NOT_RUN` examined
      nothing).
    · `NOT_APPLICABLE` — every record is `estimate_only`. `--estimate` prices a sweep and stops before
      a mutant exists, so the kill requirement does not bind. `--list` never reaches here: listing is
      its whole job and decides nothing.

    POPULATION. `eligible` is the modules the run named, and `excluded` the ones it never examined
    for mutants — the ones it only priced, plus the ones whose run NEVER STARTED. `checked` is the
    remainder, the ones it did examine. `undecided` rides in `result`, because it is what the
    criterion counts rather than a slice of the population: a module whose generation timed out, or
    whose results pass went unread, WAS examined and then declined to decide.

    ⚠️ A NEVER-STARTED MODULE IS EXCLUDED, NOT CHECKED (§∅/§🧾). `checked` used to be
    `eligible - priced`, so a record carrying an `error` — which `sweep_exit_verdict` describes in
    words as "the run never started" — was counted as examined and `excluded` stayed 0. The status
    and the exit code were honest; the population block a machine consumer reads was not. The line
    is the one the contract draws: `checked` is what the run LOOKED AT, so a module mutmut was never
    launched over belongs with the priced ones."""
    priced = sum(1 for r in records if r.get("estimate_only"))
    # `estimate_only` first: a priced record is already excluded, and counting it twice would break
    # `checked + excluded == eligible`, which the contract requires.
    never_started = sum(1 for r in records if r.get("error") and not r.get("estimate_only"))
    eligible = len(records)
    checked = eligible - priced - never_started
    evidence = ["capture-host/tools/mutate.py", "capture-host/mutation_sweep.py"]
    evidence += [f"capture-host/{r['module']}" for r in records if r.get("module")]
    population = {"checked": checked, "eligible": eligible, "excluded": priced + never_started}
    if not records:
        return {
            "status": "NOT_RUN",
            "population": population,
            "result": None,
            # `sweep_exit_verdict` names this case itself; the fallback exists so the object cannot be
            # built reasonless if a caller ever passes an empty records list with no reasons.
            "reason": reasons[0] if reasons else "the sweep named no module, so nothing was examined",
            "evidence": evidence,
        }
    if checked == 0 and never_started:
        # ⚠️ NOT the NOT_APPLICABLE below. That status says the rule does not bind over a run that
        # went as intended; this one is a run that never got going, which is `NOT_RUN` — it examined
        # nothing (§🧾). Before `never_started` left `checked`, this case reported UNKNOWN over a
        # population claiming the modules were examined, so neither half said what happened.
        return {
            "status": "NOT_RUN",
            "population": population,
            "result": None,
            "reason": "; ".join(reasons)
            if reasons
            else f"{never_started} module(s) never started, and no other module was examined",
            "evidence": evidence,
        }
    if checked == 0:
        return {
            "status": "NOT_APPLICABLE",
            "population": population,
            "result": None,
            "reason": f"--estimate priced {priced} module(s) and examined no mutant, so the kill requirement does not bind",
            "evidence": evidence,
        }
    result = {
        "modules": eligible,
        "priced": priced,
        "examined": checked,
        "never_started": never_started,
        "undecided": len(reasons),
    }
    if reasons:
        return {
            "status": "UNKNOWN",
            "population": population,
            "result": result,
            "reason": "; ".join(reasons),
            "evidence": evidence,
        }
    return {
        "status": "PASS",
        "population": population,
        "result": result,
        "reason": None,
        "evidence": evidence,
    }
