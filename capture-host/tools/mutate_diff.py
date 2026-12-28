#!/usr/bin/env python3
# tepna-capture — tools/mutate_diff.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# DIFF-SCOPED MUTATION GATE — the one form of mutation testing that belongs in CI.
#
# `tools/mutate.py` is the audit: it sweeps a whole module and hands back leads for a human to triage.
# It must never be a gate, because a large fraction of any module's survivors are legitimately
# untestable (a log string, an unreachable defensive branch, a float boundary), and a gate that reds on
# those gets switched off — which is worse than not having one.
#
# DECISION LOGIC LIVES IN `mutation_diff.py`, one directory up, because that is inside the coverage
# floor and this is not. What remains here is git/subprocess/argparse/IO only. If a function you are
# adding can give a WRONG ANSWER rather than failing loudly, it belongs up there — `is_string_only`
# did exactly that for weeks while sitting here unmeasured (see that module's header).
#
# THIS is the gate, and the difference is scope, not severity: mutate only the functions a PR actually
# TOUCHED, and require those mutants killed. It enforces exactly one rule, and it is the rule the
# 2026-08-02 audit showed was missing —
#
#     IF YOU CHANGED THIS LINE, SOME TEST CAN SEE IT.
#
# Precedent for why that rule pays: diskguard.py sat at 100% statement+branch coverage while
# `min_free_gb > 0 and free_gb < min_free_gb` could be flipped to `or` — turning the low-disk alert into
# one that fires on every poll forever — with the whole suite green. Coverage asked "did this line
# run?"; nothing asked "would anyone notice if it were wrong?"
#
# ── Deliberate design choices ────────────────────────────────────────────────────────────────────────
#
# * FUNCTION granularity, not line. mutmut names mutants per function (`module.x_func__mutmut_N`), and
#   a changed line's mutants are addressed by the enclosing function. Slightly wider than the diff,
#   which is the safe direction: it catches a changed line whose behaviour is only observable through
#   a sibling line.
# * STRING-LITERAL mutants are excluded. 29 of the 33 survivors on capture.py's `_now` were mutations
#   of log-message wording. Requiring those killed would mean asserting on log prose, which is exactly
#   the kind of test that makes a suite brittle without making it truthful.
# * THE UNIT IS THE FUNCTION, SO A BACKLOG CAN BE INHERITED — and `mutation-survivors.json` is what
#   says whose it is. A survivor recorded `open` against that module and function AT `--base` is
#   reported as inherited and does not fail the run; everything else fails exactly as before, and a
#   function the record never saw inherits nothing (`mutation_diff.baseline_from_ledger`). Measured
#   2026-10-30 on #4126: one logging line added to `radioclock.main` made 27 survivors of untouched
#   code blocking, and the same line moved out of `main` passed with 0.
# * NO-OP ON A PR THAT TOUCHES NO PYTHON. Prints, exits 0. A gate that runs when it has nothing to say
#   trains people to ignore it.
# * It reports the mutmut command to reproduce each survivor, because a CI failure that cannot be
#   re-run locally is a wall, not a signal.
# * EQUIVALENT MUTANTS ARE RECORDED WITH EVIDENCE, NOT ARGUED IN A PR COMMENT. Some survivors cannot
#   be killed by ANY input. `if not (len(tail) == 6 and tail.isdigit())` mutated to `or` is one: every
#   string the weakened guard lets through then fails `strptime(tail, "%H%M%S")` and returns False by
#   the same path, so no input distinguishes them (probed over 133,495 generated names, zero
#   difference). Leaving those red forever is precisely how this file's own header says a gate dies —
#   "trains people to ignore it" — and waving them through in prose is how it starts lying.
#   So the classification lives in `tools/mutate-equivalence.json`, mirroring the JS sibling at the
#   repo root, and it CANNOT flatter the verdict: an entry excuses a mutant only while that mutant is
#   BOTH still generated AND still surviving. Three states are reported loudly, never absorbed:
#     REFUTED  — the entry claims equivalence and the mutant was KILLED. A distinguishing input exists
#                after all, so the entry is wrong. Fix the entry, never the test that killed it. This
#                is the only way a stale file could hide a real gap, so it FAILS the gate.
#     ORPHANED — the entry matches no generated mutant (the line moved). Excluded from every count, so
#                a stale entry shrinks nothing.
#     unclassified survivors fail the gate exactly as before. Silence is never equivalence.
#   Keyed on the mutant's own DIFF (its -/+ line pair), never on mutmut's `__mutmut_N` index — that
#   index renumbers whenever anything earlier in the function changes, so an entry keyed on it would
#   silently begin excusing a DIFFERENT mutation.
#
#   python tools/mutate_diff.py --base origin/main
#   python tools/mutate_diff.py --base origin/main --report-only     # never exit non-zero

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import subprocess
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent

sys.path.insert(0, str(HERE))
from mutation_sweep import deselect_args  # noqa: E402
from mutation_diff import (  # noqa: E402
    report_only_refusal_note,
    EMPTY_DIFF,
    INTERFACE_STRING,
    STRING_ONLY,
    SURVIVED,
    UNDECIDABLE,
    UNDECIDED,
    annotation_only,
    baseline_from_ledger,
    clean_run_failures,
    clean_run_refusal,
    cut_run_finished,
    clean_run_exhaustion_verdict,
    classify,
    diff_key,
    inherited_report,
    entry_before_in_source,
    function_of_mutant,
    kill_is_a_detection,
    claim_covers,
    claimed_pairs,
    claims_to_corroborate,
    refutation_witnessed,
    witness_could_not_look,
    witness_has_no_mutant,
    witness_run,
    mutant_file_line,
    survivor_location,
    survivor_report,
    in_glob_scope,
    timed_out_in_scope,
    retry_outcome,
    source_function_of_glob,
    undecided_by_function,
    unmutatable_decorator,
    crash_refusal_verdict,
    unmeasured_zero,
    functions_covering,
    functions_with_changed_ast,
    refusal_reason,
    selftest,
    split_results,
    string_only_verdict,
    resolve_interpreter,
    zero_population_verdict,
    result_inconsistency,
    GATE_BUDGET_SEC,
    GATE_STEP_SEC,
    gate_limit_note,
    gate_rests,
    budget_refusal,
    cached_stats_sec,
    installed_generator,
    prework_record,
    prework_unmeasured_note,
    PREWORK_FILE,
    budget_exhaustion_verdict,
    memory_exhaustion_verdict,
    verdict_object,
    parse_exclusions,
    declared_exclusion_status,
    declared_module,
    count_functions,
    module_exclusion_note,
    unmeasured_rows,
    declared_module_rows,
    merge_unmeasured,
    EXCLUSIONS_FILE,
)


def _primary_checkout_venv() -> str | None:
    """The venv of the checkout this worktree shares its object store with, or None.

    IO ONLY — the decision is `mutation_diff.resolve_interpreter`. `--git-common-dir` is the shared
    `.git` (in a worktree it points at the PRIMARY checkout's, which is exactly the one that has a
    venv), so its parent is that checkout's root. In the primary checkout it resolves to the same path
    as `HERE`, which is why the order override → primary → own is safe everywhere.
    """
    try:
        r = subprocess.run(
            ["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], cwd=HERE, capture_output=True, text=True
        )
    except OSError:
        return None
    if r.returncode != 0 or not r.stdout.strip():
        return None
    return str(Path(r.stdout.strip()).parent / "capture-host" / ".venv" / "bin" / "python")


_PY_CANDIDATES = [c for c in (_primary_checkout_venv(), str(HERE / ".venv" / "bin" / "python")) if c]
_PY_PATH, _PY_NOTE = resolve_interpreter(
    os.environ.get("MUTATE_DIFF_PYTHON"), _PY_CANDIDATES, lambda pth: Path(pth).exists()
)
VENV_PY = Path(_PY_PATH) if _PY_PATH else Path(HERE / ".venv" / "bin" / "python")

_HUNK = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@")

# §3 (OXYII-G1-FOLLOWUPS) — run_one's `error` key covers ONE failure (no test names the module); a mutmut
# that crashed AFTER generation returns a real rc and no error, and the loop below counted it as a clean,
# empty run — the module dropped out of the gate while listed as covered. mmeta reads the scratch's meta
# to count mutants actually TESTED, the direct signal that heuristic misses. Loaded by path (script cwd).
import importlib.util as _ilu

_mmspec = _ilu.spec_from_file_location("mmeta", HERE / "mmeta.py")
# See the same guard in tools/mutate.py: a missing spec or loader otherwise surfaces as an
# AttributeError on None, pointing at the wrong line.
if _mmspec is None or _mmspec.loader is None:
    raise ImportError(f"cannot load mmeta from {HERE / 'mmeta.py'}")
mmeta = _ilu.module_from_spec(_mmspec)
_mmspec.loader.exec_module(mmeta)


def _read_base_source(base: str, module: str) -> str | None:
    """`module` as it exists at `base`, or None when git cannot produce it (a new file, a shallow
    clone). None means "cannot compare", which narrows nothing — never "unchanged"."""
    try:
        r = subprocess.run(["git", "show", f"{base}:capture-host/{module}"], cwd=HERE, capture_output=True, text=True)
    except OSError:
        return None
    return r.stdout if r.returncode == 0 else None


def _read_source(path: Path) -> str:
    """The module's text, or '' when unreadable. THE READ IS PLUMBING and stays on this side of the
    split; `functions_covering` takes text. '' parses to an empty tree, so an unreadable file yields
    no function stems — byte-identical to the OSError branch this replaced."""
    try:
        return path.read_text(encoding="utf-8")
    except OSError:
        return ""


def changed_lines(base: str) -> dict[str, set[int]]:
    """{module.py: {changed line numbers}} for capture-host's own top-level modules.

    `--unified=0` so the hunk headers bound only genuinely changed lines rather than context — context
    lines would pull in neighbouring functions nobody touched, and a gate that blames you for your
    neighbour's code is one you learn to ignore."""
    out: dict[str, set[int]] = {}
    diff = subprocess.run(
        ["git", "diff", "--unified=0", f"{base}...HEAD", "--", "capture-host/*.py"],
        cwd=HERE.parent,
        capture_output=True,
        text=True,
    )
    if diff.returncode != 0:
        raise SystemExit(f"git diff failed: {diff.stderr.strip()}")
    current: str | None = None
    for line in diff.stdout.splitlines():
        if line.startswith("+++ b/"):
            p = line[6:]
            name = Path(p).name
            # Only this package's own top-level modules; tests and subdirs are not mutated.
            current = name if p == f"capture-host/{name}" and name.endswith(".py") else None
            continue
        if current and (m := _HUNK.match(line)):
            start, count = int(m.group(1)), int(m.group(2) or 1)
            if count:  # count 0 means a pure deletion — nothing new to mutate
                out.setdefault(current, set()).update(range(start, start + count))
    return {k: v for k, v in out.items() if v}


EQUIV_FILE = HERE / "tools" / "mutate-equivalence.json"


def load_equivalence() -> dict:
    """The recorded classification, or {} if absent — a missing file must not crash the gate."""
    try:
        raw = json.loads(EQUIV_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if isinstance(raw, dict):
        raw.pop("_README", None)
        return raw
    return {}


SURVIVOR_LEDGER = "mutation-survivors.json"


def load_survivor_baseline(base: str, lane: str = "py") -> dict:
    """The inherited set, read from the ledger AS COMMITTED AT `base` — never from the working tree.

    🔴 `git show` IS THE WHOLE GUARD. The tree's copy is the one this branch can write, so reading it
    would let a PR record its own survivors and clear its own gate in the same commit. At `base` the
    record is main's, which is the only reading of "pre-existing" that a branch cannot author.

    An absent, unreadable or malformed ledger returns {} — every survivor then blocks, which is this
    gate's behaviour before the record existed. A baseline that cannot be read must never excuse.
    """
    try:
        r = subprocess.run(["git", "show", f"{base}:{SURVIVOR_LEDGER}"], cwd=HERE, capture_output=True, text=True)
    except OSError:
        return {}
    if r.returncode != 0:
        return {}
    try:
        return baseline_from_ledger(json.loads(r.stdout), lane)
    except ValueError:
        return {}


EXCLUSIONS_PATH = HERE / "tools" / EXCLUSIONS_FILE
UNMEASURED_PATH = HERE / "tools" / "mutate-unmeasured.json"


def count_module_functions(path) -> int:
    """`count_functions` over a file; 0 when it cannot be read. The count is for REPORTING the size of
    a module-level blind spot, so an unreadable module must not fail the gate over it."""
    try:
        return count_functions(path.read_text(encoding="utf-8"))
    except OSError:
        return 0


def load_exclusions() -> dict:
    """The declared exclusions, or `{}` — and a MALFORMED file is `{}` too, loudly.

    Asymmetric on purpose, and the asymmetry is the safety property: a missing or broken exclusion file
    must never be able to *grant* an exclusion, so every failure path yields the empty set and the gate
    keeps its UNKNOWN. `parse_exclusions` is the strict reader; this is the one place that decides what
    a reader's refusal means operationally, and it means "nothing is declared".
    """
    try:
        return parse_exclusions(EXCLUSIONS_PATH.read_text(encoding="utf-8"))
    except OSError:
        return {}
    except ValueError as exc:
        print(f"  ⚠ {EXCLUSIONS_PATH.name} is malformed and grants NOTHING: {exc}", flush=True)
        return {}


def _head_sha() -> str | None:
    """Short sha of the tree the gate ran in — provenance of the RUN; None outside a checkout."""
    try:
        r = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=HERE, capture_output=True, text=True)
        return r.stdout.strip() or None if r.returncode == 0 else None
    except OSError:
        return None


def _now_utc() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


# The child of `mutant_shows`. It prints one JSON line for each mutant, so a fault keeps the earlier ones.
_SHOWS_CHILD = """
import json, sys
from mutmut.__main__ import status_by_exit_code
from mutmut.mutation.data import SourceFileMutationData
from mutmut.mutation.diff_apply import get_diff_for_mutant
from mutmut.utils.file_utils import walk_mutatable_files
names = json.load(sys.stdin)
want, found = set(names), {}
for path in walk_mutatable_files():
    data = SourceFileMutationData(path=path)
    data.load()
    for name in want.intersection(data.exit_code_by_key):
        found.setdefault(name, (path, status_by_exit_code[data.exit_code_by_key[name]]))
for name in names:
    try:
        path, status = found[name]
        text = f"# {name}: {status}\\n{get_diff_for_mutant(name, path=path)}\\n"
        print(json.dumps([name, text]), flush=True)
    except Exception as e:
        print(f"{name}: {type(e).__name__}: {e}", file=sys.stderr)
"""


def mutant_shows(work: Path, names: list[str]) -> dict[str, str]:
    """The diff of each named mutant, byte for byte as `mutmut show` prints it.

    One process reads them all. `mutmut show` starts an interpreter for each mutant, at 0.3 to 0.5 s each,
    and a function can have hundreds. A mutant that could not be read has NO entry, and the run says how
    many there are: a caller reads "" for it, which is no key and never a reason to put a survivor aside.
    """
    if not names:
        return {}
    r = subprocess.run(
        [str(VENV_PY), "-c", _SHOWS_CHILD], cwd=work, input=json.dumps(names), capture_output=True, text=True
    )
    shows = {}
    for ln in r.stdout.splitlines():
        try:
            row = json.loads(ln)
        except ValueError:
            continue  # a killed child can cut its last line; that mutant counts as lost below
        if isinstance(row, list) and len(row) == 2 and row[0] in names:
            shows[row[0]] = row[1]
    lost = [n for n in names if n not in shows]
    if lost:
        why = (r.stderr.strip().splitlines() or [f"exit {r.returncode}"])[-1]
        print(f"    ! {len(lost)} of {len(names)} mutant diff(s) could not be read, first {lost[0]}: {why}", flush=True)
    return shows


def main(argv=None) -> int:
    undecided: list[dict] = []  # mutants mutmut could not settle — never "killed"; see split_results
    ap = argparse.ArgumentParser(description="Diff-scoped mutation gate for capture-host")
    ap.add_argument("--base", default="origin/main", help="merge base to diff against")
    ap.add_argument("--report-only", action="store_true", help="never exit non-zero")
    ap.add_argument("--json", default=None, help="write the verdict here")
    ap.add_argument("--selftest", action="store_true", help="pin the classifier, run no mutants")
    ap.add_argument(
        "--record-unmeasured",
        action="store_true",
        help="ingest this run's refused functions into tools/mutate-unmeasured.json (writes no verdict)",
    )
    ap.add_argument(
        "--verdict-sample",
        action="store_true",
        help="print one synthetic tepna.verdict/1 object built by the real builder and exit (the adoption gate reads this — cheap, corpus-free)",
    )
    a = ap.parse_args(argv)

    if a.selftest:
        return selftest()
    # A STALE ARTIFACT IS WORSE THAN AN ABSENT ONE (§∅). `--json` is written by `emit`, at the end;
    # anything that ends the run before that — an uncaught exception, a SIGKILL from the harness
    # watchdog, an `os._exit` deep in a library — leaves the PREVIOUS run's file on disk, and a
    # consumer polling it reads a PASS that describes a run which no longer exists. Removing it up
    # front makes the file say what actually happened: its ABSENCE means no verdict was reached,
    # which is a fact, where a stale PASS is a falsehood. Cheap, and it costs nothing when the run
    # completes normally because `emit` writes the file whole.
    if a.json:
        Path(a.json).unlink(missing_ok=True)
    if a.verdict_sample:
        print(
            json.dumps(
                verdict_object(
                    "PASS",
                    checked=2,
                    eligible=2,
                    result={"generated": 9, "decided": 9, "killed": 9, "survived": 0, "undecided": 0, "excused": 0},
                    reason=None,
                    evidence=["capture-host/tools/mutate_diff.py", "capture-host/mutation_diff.py"],
                    commit=_head_sha(),
                    at=_now_utc(),
                    base="origin/main",
                ),
                indent=1,
            )
        )
        return 0

    # ── tepna.verdict/1 — every exit below emits ONE object (VERDICT-CONTRACT §3b step 5) ─────────
    # `emit` writes it into the JSON record (top-level `verdict`), prints one line, and returns the exit
    # code it was given, so an exit path cannot leave without a verdict. Prose above it is explanation.
    verdict: dict = {"base": a.base, "modules": {}, "survivors": []}
    # `astNarrowed` rides in the RESULT because the object is the API: a reader must be able to
    # see that scope was narrowed, and by how much, without parsing the prose above it.
    _counts = {
        "generated": 0,
        "decided": 0,
        "killed": 0,
        "survived": 0,
        "undecided": 0,
        "excused": 0,
        "refuted": 0,
        "astNarrowed": 0,
        # THE TWO EXCLUSIONS THAT HAD NO COUNTER. A string-literal mutant and a no-op mutant are both
        # dropped from the required set below, and until now neither appeared anywhere in the verdict:
        # not in `result`, not in `classification`. On #3654 that hid SIX decided mutants under a PASS
        # whose every other number was honest (`mutation_diff.result_inconsistency`'s fourth bullet).
        "notRequired": 0,
        "emptyDiff": 0,
        # THE EXCLUSION THAT STOPPED BEING ONE (owner ruling 2026-11-29, board #10139 item 4,
        # STRING-MUTANT-REQUIREDNESS §5). A string mutant the placing rule reads as INTERFACE is now
        # REQUIRED, so it never enters `notRequired` and it is NOT an exclusion. It is counted all
        # the same, because the number that moved is the evidence the rule did anything: §6c measured
        # 1036 interface-reaching mutants excused over 157 diffs before the rule, a 0.665 share of
        # every exclusion, and a reader needs to watch that share fall.
        "interfaceString": 0,
        # THE BOUND IS PART OF THE MEASUREMENT. A mutant reported UNDECIDED because the clock ran out
        # says nothing about the suite, and a reader cannot tell that case from "no test covers it"
        # unless the verdict says how many mutants ran again under the wider bound and how many that
        # settled (residue `2026-10-19-a-mutant-whose-cost-is-a-wait-spends-its-own-bound`).
        "timeoutRetried": 0,
        "boundTooTight": 0,
    }
    # THE BLAME SPLIT, IN THE OBJECT AND NOT ONLY IN THE PROSE (§🧾). A consumer reading
    # `survived: 30` beside `status: PASS` needs the two numbers that reconcile them: how many this
    # run BLOCKED on, and how many main's record already owned.
    #
    # NULL, NOT ZERO (§∅), and therefore its OWN dict. Both are decided by `classify`, and four
    # exits above it return without reaching it — a preflight refusal, a PR with no Python, a budget
    # refusal, a self-inconsistent verdict. `0` there would read as "the record owned nothing" on a
    # run that never looked. Kept OUT of `_counts` because one `None` inside that literal widens
    # every counter in it to `int | None`, and the arithmetic on `decided`, `notRequired` and
    # `emptyDiff` stops type-checking — five errors over a 0 mypy baseline, for two keys nothing ever
    # counts up. `emit` merges the two dicts into the one `result`.
    _blame: dict[str, int | None] = {"inherited": None, "blocking": None}
    _pop = {"checked": 0, "eligible": 0}
    # THE SCOPE, so the prose can name it truthfully. The gate mutates whole FUNCTIONS (#1761 —
    # "slightly wider than the diff, which is the safe direction"), and saying "survived on lines
    # this branch changed" told a reader the survivors were on their diff. They are usually not:
    # on one measured run 30 survivors were reported that way and NONE was on a changed line.
    _scope = {"lines": 0, "functions": 0}
    _ran_box = [0]  # mirrors `_ran` (a local of main, rebound below) so emit() can read it
    _narrow_box = [0]  # same trick for the AST-narrowed count, for the same reason
    # A mutant that hit the FIRST wall bound and ran again under the wider one. `settled` holds the
    # names the retry settled either way — killed or surviving — because the second run is harvested
    # through the ordinary survivor path and this counter never claims a kill (mutation_diff.retry_outcome).
    # ⚠️ BOUND HERE, BESIDE THE OTHER THINGS `emit` READS, AND NOT BESIDE THE RETRY LOOP THAT FILLS IT.
    # It was declared next to the loop, 101 lines below the first `emit` call, and `emit` reads it on
    # every path: the three early returns above the loop therefore raised `NameError` and the gate
    # exited 1 with a traceback. The worst of the three was the preflight REFUSAL, whose whole purpose
    # is to keep a gate that cannot look from reporting green — it stopped being distinguishable from
    # an ordinary crash. `tests/test_mutate_diff_emit_scope.py` now fails on the next name bound late.
    _timeout_retry: dict = {"retried": 0, "settled": [], "stillTimingOut": [], "newlyTimingOut": []}

    def _checked() -> int:
        """How many modules this run actually examined. ONE expression, because the prose below and the
        verdict in `emit` both need it and computing it twice is how they disagreed: the prose read
        `_pop["checked"]` BEFORE `emit` assigned it, so a run that mutated six functions printed
        "nothing was mutated". Caught by running the plant and a real diff and reading both outputs."""
        return min(_pop["eligible"], max(_pop["checked"], _ran_box[0]))

    def emit(status, reason, code, evidence=None, phase=None):
        _pop["checked"] = _checked()
        _counts["astNarrowed"] = _narrow_box[0]
        _counts["survived"] = len(verdict.get("survivors", []))
        _counts["undecided"] = len(undecided)
        _counts["timeoutRetried"] = _timeout_retry["retried"]
        _counts["boundTooTight"] = len(_timeout_retry["settled"])
        # A PASS OVER NOTHING IS NOT A PASS (§🧾). Python changed, every changed line fell outside
        # mutation scope, each file was correctly announced as skipped — and then this emitted PASS with
        # `checked: 0`, which the contract calls invalid. NOT_APPLICABLE is what the same function
        # already emits one case over, when no `capture-host/*.py` changed at all.
        status, reason = zero_population_verdict(status, _pop["checked"], reason)
        # AND THE NUMBERS MUST AGREE WITH EACH OTHER. `generated: 0, decided: 0, survived: 26` shipped in
        # a real artifact: survivors of a population the same object said did not exist. A verdict whose
        # own counters contradict is UNKNOWN — not PASS (it cannot vouch for the green) and not FAIL
        # (the findings may be miscounted too) — and it says so out loud rather than in the JSON only.
        _bad = result_inconsistency(_counts, len(verdict.get("survivors", [])), len(undecided))
        if _bad:
            print(f"\nmutate-diff: REFUSING — this verdict's own numbers disagree: {_bad}")
            print(
                "  Deliberately not a pass and not a failure: a tool that cannot count what it did\n"
                "  cannot tell you what it found."
            )
            status, reason, code = "UNKNOWN", f"verdict self-inconsistent: {_bad}", 2
        obj = verdict_object(
            status,
            checked=_pop["checked"],
            eligible=_pop["eligible"],
            result={**_counts, **_blame},
            reason=reason,
            evidence=["capture-host/tools/mutate_diff.py"] + (evidence or []),
            commit=_head_sha(),
            at=_now_utc(),
            base=a.base,
        )
        # WHICH PHASE ate the budget, as a field and not only inside the prose reason. Three phases can
        # each end a run having decided nothing — generation, the mutant pass, the results read — and a
        # reader deciding what to make smaller needs to know which without parsing English. Absent when
        # no phase is implicated, never a placeholder (§∅).
        if phase is not None:
            obj["phase"] = phase
        verdict["verdict"] = obj
        if a.json:
            Path(a.json).write_text(json.dumps(verdict, indent=2), encoding="utf-8")
        # THE PRINTED LINE IS THE OBJECT (§🧾). This printed `{status, population, reason}`, so the
        # only object a LOCAL run offered a PR body carried no `schema`, no `criterion`, no
        # `evidence` and no `producedBy.commit`, and `tools/pr-compliance.mjs` keys its extractor on
        # `schema` — a body quoting the line was examined without being read. The whole object was
        # already built above and reached a file under `--json`; only the print was narrow (residue
        # `2026-10-25-the-mutation-gate-prints-a-three-key-projection-of-its-verdict`).
        print("\nVERDICT (tepna.verdict/1): " + json.dumps(obj))
        return code

    changed = changed_lines(a.base)
    if not changed:
        print(f"mutate-diff: no capture-host/*.py changed against {a.base} — nothing to check.")
        return emit("NOT_APPLICABLE", f"no capture-host/*.py changed against {a.base} — the criterion does not bind", 0)

    # ── ANNOTATION-ONLY EXCLUSION (measured on #1946) ────────────────────────────────────────
    # Touching a signature line pulls the whole function into mutation scope, so four one-line
    # widenings surfaced 30 PRE-EXISTING survivors and blocked a behaviour-neutral typing PR.
    # A signature annotation does not execute; if the WHOLE file's diff strips to nothing, the
    # file leaves scope — loudly, naming the check. The comparison base is the MERGE-BASE (the
    # same ref `changed_lines`' three-dot diff measures against), never the base branch tip.
    # Fail-closed: an unreadable base version or a parse failure keeps full scope.
    _mb = subprocess.run(["git", "merge-base", a.base, "HEAD"], cwd=HERE.parent, capture_output=True, text=True)
    _base_sha = _mb.stdout.strip() if _mb.returncode == 0 and _mb.stdout.strip() else a.base
    for module in sorted(changed):
        _old = subprocess.run(
            ["git", "show", f"{_base_sha}:capture-host/{module}"], cwd=HERE.parent, capture_output=True, text=True
        )
        if _old.returncode != 0:
            print(f"  {module}: base version unreadable — full scope kept (fail-closed)")
            continue
        # `_excl_why`, not `_why`: the refusal reason below is a DIFFERENT kind of "why" (str | None
        # vs str) and reusing one name for both makes the second assignment a type error — mypy binds
        # the name at its first assignment. Two meanings, two names.
        _excl, _excl_why = annotation_only(_old.stdout, _read_source(HERE / module))
        if _excl:
            print(f"  {module}: {len(changed[module])} changed line(s) — {_excl_why}; EXCLUDED from mutation scope")
            del changed[module]
    if not changed:
        print("mutate-diff: every changed module is signature-annotation-only — nothing behavioural to mutate.")
        return emit(
            "NOT_APPLICABLE", "every changed module is signature-annotation-only — nothing behavioural to mutate", 0
        )

    # ── PREFLIGHT — refuse rather than green when the gate cannot actually run ──────────────
    # Checked BEFORE any work, because the failure is total: no mutmut means no mutants for any
    # module, and the loop below would report every one of them as clean.
    #
    # Exit 2, and NOT suppressed by --report-only. That flag's contract is "never exit non-zero"
    # about FINDINGS; this is not a finding, it is the tool being unable to look, and hiding it
    # behind report-only would re-create the exact false green this guard exists to remove. The
    # distinct code also lets a caller tell "could not check" from "found survivors" (exit 1).
    try:
        _rc: int | None = subprocess.run(
            [str(VENV_PY), "-c", "import mutmut"], capture_output=True, text=True
        ).returncode
    except OSError:
        _rc = None
    # NAME THE PATHS. A refusal reading "the capture-host venv is missing" in a worktree told a
    # developer nothing about where to point `MUTATE_DIFF_PYTHON`; `_PY_NOTE` carries what was
    # actually tried, in order.
    _why = refusal_reason(_PY_PATH is not None and VENV_PY.exists(), _rc)
    if _why:
        _why = f"{_why} [{_PY_NOTE}]"
    if _why:
        print(f"mutate-diff: REFUSING — {_why}")
        print(
            "  Nothing was mutated, so nothing can be concluded. This is deliberately not a pass:\n"
            "  a gate that cannot see must not report green."
        )
        return emit("NOT_RUN", f"preflight refusal: {_why}", 2)

    import importlib.util

    spec = importlib.util.spec_from_file_location("mut", HERE / "tools" / "mutate.py")
    if spec is None or spec.loader is None:
        raise ImportError(f"cannot load mutate from {HERE / 'tools' / 'mutate.py'}")
    mut = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mut)

    # A REFUTED entry can only be detected by knowing the full GENERATED set: a claimed key that was
    # generated but is not surviving was killed, so the claim is false. Enumerating that costs one
    # `mutmut show` per mutant, paid ONLY for modules the equivalence file actually claims.
    _equiv_pre = load_equivalence()
    generated_keys: set = set()
    # THE SAME SET, WITH ITS MODULE. `classify` reads this one, because a key alone cannot say which
    # module generated the mutant, and a stranger module's key then sent a claimed entry into
    # `not_decided` and refused the run (board #10956; the case is #6484). `generated_keys` keeps the
    # bare form for the isolated-run scan below, which is already module-aware through
    # `_work_of_mutant` and `claim_covers`.
    generated_pairs: set = set()
    # The keys this run EXCLUDED from the required set rather than failed to measure — see
    # `mutation_diff.classify`'s `not_required`. Collected where the exclusion is decided, so the two
    # can never disagree about which mutants were dropped.
    not_required_keys: set = set()
    # RAW pytest exit codes per key, and the mutant NAME per key so a would-be refutation can be
    # re-run in isolation. mutmut's status WORD is not enough: it calls pytest's exit 3 a kill in
    # as many words (`3: "killed"  # internal error in pytest means a kill`), and contention
    # produces exit 3 on a tree whose tests all pass. See mutation_diff.kill_is_a_detection.
    _exit_by_key: dict = {}
    _mutant_of_key: dict = {}
    # ⚠️ THE TWO MAPS ABOVE ARE KEYED ON THE DIFF TEXT ALONE, so a second mutant sharing one key
    # OVERWRITES the first and its exit code is gone. That is how a kill in one function came to refute
    # a claim made about another (residue `2026-10-04-an-equivalence-key-cannot-name-its-function`).
    # This map keeps the pair, so a kill can be attributed to the function it happened in.
    _exit_by_pair: dict = {}
    # The work tree each mutant was GENERATED in, BY ITS FULL NAME. A sibling map keyed on the diff
    # text stood here, and when two modules shared one bare-statement key (`- continue | + break`)
    # the LAST module's tree stood under it: an isolated run of the other module's mutant asked
    # mutmut for a name that tree never generated — "nothing matches", no exit code, and three claims
    # REFUSED as unsettled on #4049 (nightqc mutants re-run in timeline's tree). The key-keyed map is
    # gone (board #10956): nothing may read a module off the diff text alone.
    _work_of_mutant: dict = {}
    # The preflight proves mutmut IMPORTS; these prove it actually ran. Measured on this repo's own
    # venv, importable-but-unusable is a real state, not a hypothetical — so an import check alone
    # would still fail open. If every invocation errored, no mutant was ever tested.
    _attempted = _ran = 0
    _crashed: list = []  # §3 — globs that returned no error yet tested zero mutants (silent drop-out)
    _nothing_to_mutate: list = []  # §3b — globs with NO generated mutants: benign, not a failure
    # NOT the same thing, and conflating them is the defect: a property generates no mutants because
    # THIS TOOL CANNOT MUTATE ONE, so it was never examined. Counted apart so the summary can say so.
    _unexaminable: list = []
    _out_of_scope: int = 0  # undecided mutants belonging to functions the diff never touched
    # §3c — a glob whose COUNT could not be trusted: the scan read nothing, or two independent
    # counts of the same mutants disagreed. Neither "crashed" (something did run) nor "nothing to
    # mutate" (that claims a fact about the code); the honest word is that this tool cannot say.
    _unmeasured: list[str] = []
    # ── THE RUN BUDGET (mutation_diff.GATE_BUDGET_SEC) — a refusal is a verdict, a SIGTERM is not ──
    _gate_t0 = time.monotonic()
    _declared = load_exclusions()
    # The committed stats-pass record, read ONCE: every CI run is a fresh scratch, so this file is the
    # only measurement the pre-work bound ever has there. Unreadable or malformed reads as EMPTY, which
    # means every module reports its bound unevaluated — loud, and never a fabricated prediction.
    try:
        _prework = prework_record((HERE / "tools" / PREWORK_FILE).read_text(encoding="utf-8"), installed_generator())
    except OSError:
        _prework = {}
    _prework_unmeasured: list[str] = []  # modules whose pre-work bound examined nothing, with reasons
    _declared_modules: list[dict] = []  # modules retired by a MODULE-level declaration, with counts
    _refused_budget: list[str] = []
    _refused_memory: list[str] = []  # projected RSS over the cap — refused before starting
    _refused_clean: list[str] = []  # the module's own baseline is red — nothing there is measurable
    _prework_sec = 0.0  # clean-baseline time: reported, but not charged to the
    # MUTATION budget (see the comment at its measurement below)
    _refused_generation: list[str] = []  # generation outlived its phase bound — nothing was examined
    _refused_results: list[str] = []  # the mutants ran; their outcomes were never READ — also nothing examined
    _ast_narrowed = 0  # functions the line scan claimed and the AST cleared; mirrored into
    # _counts['astNarrowed'] at emit so the verdict OBJECT carries it too
    for module, lines in sorted(changed.items()):
        _msrc = _read_source(HERE / module)  # read ONCE per module; the loop below reuses it
        # ∅ A module whose scope could not be determined is UNMEASURED, never "none inside a function"
        # (ABSENCE-SURVEY 45ccc1146b37). A deleted file never reaches here (`changed_lines` keeps `+++ b/`
        # only), so an empty read of a module with changed lines is an unreadable one.
        stems = functions_covering(_msrc, lines) if _msrc else None
        if stems is None:
            _why_scope = "source does not parse" if _msrc else "source could not be read"
            print(
                f"  ⊘ {module}: NOT MEASURED — {_why_scope}; its {len(lines)} changed line(s) were never examined",
                flush=True,
            )
            _unmeasured.append(f"{module}: {_why_scope} — its changed lines were never examined")
            continue
        if not stems:
            print(f"  {module}: {len(lines)} changed line(s), none inside a function — skipped")
            continue
        # ── NARROW BY SEMANTIC CHANGE, not by line movement ────────────────────────────────────
        # `functions_covering` reads the line scan, and a formatter moves lines it did not change.
        # Intersecting with the functions whose AST actually differs keeps every real edit and drops
        # the ones a reflow only relocated. Counted and printed, never silent: a filter that does not
        # publish what it removed is the shape this gate exists to refuse.
        _base_src = _read_base_source(a.base, module)
        if _base_src is None:
            print(f"    · {module}: base revision unreadable — AST narrowing skipped, scope unchanged", flush=True)
        else:
            _ast_changed, _why_ast = functions_with_changed_ast(_base_src, _msrc)
            if _why_ast:
                print(f"    · {module}: {_why_ast}", flush=True)
            else:
                _kept = {s for s in stems if s in _ast_changed}
                if len(_kept) != len(stems):
                    _dropped = sorted(stems - _kept)
                    _ast_narrowed += len(_dropped)
                    _narrow_box[0] = _ast_narrowed
                    print(
                        f"    · {module}: {len(_dropped)} function(s) moved but not CHANGED "
                        f"(identical AST) — out of scope: {', '.join(_dropped[:6])}"
                        f"{' …' if len(_dropped) > 6 else ''}",
                        flush=True,
                    )
                stems = _kept
                if not stems:
                    print(
                        f"  {module}: {len(lines)} changed line(s), no function whose AST differs — nothing to mutate",
                        flush=True,
                    )
                    continue
        stem_mod = module[:-3]
        globs = [f"{stem_mod}.{s}__mutmut_*" for s in sorted(stems)]
        _pop["eligible"] += len(globs)
        _scope["lines"] += len(lines)
        _scope["functions"] += len(stems)
        print(
            f"  {module}: {len(lines)} changed line(s) in {len(stems)} function(s) → {', '.join(sorted(stems))}",
            flush=True,
        )
        # ── THE MODULE-LEVEL DECLARATION, CHECKED AT SELECTION (owner ruling 2026-10-03) ─────────
        # 🔴 PLACEMENT IS THE WHOLE VALUE. The declaration used to be consulted at the budget-refusal
        # point below, which is AFTER `clean_run_seconds` and after the budget has been spent: #3238
        # measured 7693 s to reach a refusal whose answer was knowable from a committed file before any
        # work started. Declaring saved the declaring PR nothing, and since a later diff rarely touches
        # the same function, it saved the fleet nothing either. Here the stems are already known, so a
        # declared module costs seconds.
        #
        # `continue` and not a return: another module in the same diff may still be measurable, and a
        # survivor there must still FAIL. Nothing is excused — the functions stay in `_pop["eligible"]`
        # (counted above) and never reach `checked`, so `excluded = eligible - checked` reports them.
        _mod_decl = declared_module(_declared, module)
        if _mod_decl:
            _covers = count_module_functions(HERE / module)
            _note = module_exclusion_note(module, sorted(stems), _covers)
            _declared_modules.append({"module": module, "scoped": sorted(stems), "covers": _covers})
            print(f"  ⊘ {_note}", flush=True)
            print(
                f"    Declared {_mod_decl['declaredAt']}: {_mod_decl['reason'][:140]}…"
                if len(_mod_decl.get("reason", "")) > 140
                else f"    Declared {_mod_decl['declaredAt']}: {_mod_decl.get('reason', '')}",
                flush=True,
            )
            print(
                "    NOT a pass and NOT an excuse for a survivor: nothing here was measured, and "
                "briefs/MUTATION-SCOPED-GENERATION-2026-09-28-BRIEF.md is what retires it.",
                flush=True,
            )
            continue
        # The clean run is timed ONCE per module and handed to every glob's run_one. Re-timing it per
        # glob was the 2026-09-17 "hang" (capture.py: 936.7 s × 5 globs before any mutant, measured).
        _tests = mut.tests_for(module)
        # THE BASELINE IS NOT MUTATION, so it is not charged to the mutation budget. Measured on #3202:
        # the clean run took 1,432 s on the runner (937 s on the rig) and the budget reported "5767s
        # left" at the moment the first mutant would have started — 20 % of a bound meant to cover
        # mutation was spent before a mutant existed, and the share grows with a slower runner. The
        # elapsed time is still REPORTED, so the run's total is visible; it is just not deducted twice.
        # THE CLEAN RUN HAS A CAP ALSO: the rest of the STEP limit, which counts the clean runs
        # (Tern, board #26628). With no rest, or with a clean run that the cap cut, the module is
        # refused with the limit named. `continue`, as for each refusal here: a later module gets the
        # same named refusal, and the report below lists each of them.
        _pre_t0 = time.monotonic()
        _step_rest = gate_rests(_pre_t0 - _gate_t0, _prework_sec, GATE_BUDGET_SEC, GATE_STEP_SEC)[1]
        _cut = bool(_tests) and _step_rest <= 0
        _clean = (0.0, False)
        if _tests and not _cut:
            try:
                _clean = mut.clean_run_seconds(_tests, cap_sec=max(1.0, _step_rest))
            except subprocess.TimeoutExpired:
                _cut = True
        _prework_sec += time.monotonic() - _pre_t0
        if _cut:
            _why_cut = (
                f"{module}: the clean run did not finish inside the step limit — {len(globs)} "
                f"function(s) selected, none mutated; not attempted, not a verdict — "
                + gate_limit_note(time.monotonic() - _gate_t0, _prework_sec, GATE_BUDGET_SEC, GATE_STEP_SEC)
            )
            _refused_budget.append(_why_cut)
            print(f"  ⊘ {_why_cut}", flush=True)
            continue
        _left = min(gate_rests(time.monotonic() - _gate_t0, _prework_sec, GATE_BUDGET_SEC, GATE_STEP_SEC))
        # ── THE BASELINE DECIDES WHETHER THIS MODULE CAN BE MEASURED AT ALL ──────────────────────
        # `clean_run_seconds` returns `(seconds, passed)` and this path read only the seconds. A red
        # baseline makes mutmut call every mutant killed — the covering tests fail without one too —
        # so the module reports total coverage over a population nothing discriminated. Refuse it
        # here, before a mutant is generated: the functions stay in `_pop["eligible"]`, never reach
        # `checked`, and `excluded = eligible - checked` reports them. `continue` and not a return,
        # because another module in the same diff may still have a green baseline and a survivor
        # there must still FAIL.
        if _tests and not _clean[1]:
            _why_clean = clean_run_refusal(module, _clean[0], len(globs))
            _refused_clean.append(_why_clean)
            print(f"  ⊘ {_why_clean}", flush=True)
            continue
        # THE BOUND READS A MEASUREMENT OR SAYS IT HAS NONE. `budget_refusal` returning None means this
        # bound raised no refusal — with an unmeasured stats pass that is NOT "the module fits", so the
        # absence is printed and carried into the verdict rather than passing silently (§∅).
        _stats_sec, _stats_basis = cached_stats_sec(_prework, module, _tests, _clean[0])
        _why_budget = budget_refusal(module, _clean[0], len(globs), _left, _stats_sec, _stats_basis)
        if _why_budget:
            print(f"  ⊘ {_why_budget}", flush=True)
            _refused_budget.append(_why_budget)
            continue
        if _stats_sec is None:
            _note = prework_unmeasured_note(module, _clean[0], len(globs), _stats_basis)
            _prework_unmeasured.append(_note)
            print(f"  … {_note}", flush=True)
        # ── ONE MUTMUT RUN PER MODULE, NOT ONE PER FUNCTION ─────────────────────────────────────
        # mutmut pays its fixed passes once per command line: it lists every test, then runs the covering
        # selection clean in ONE process. The first shape here gave each function its own command line "so
        # one slow function cannot hide the others", and the fixed passes then cost N times. Measured in CI
        # on #8297: ~11.5 min per function of `verdict.py`, nearly all of it that clean pass, and the 7200 s
        # budget ran out with no survivor found.
        # A slow function hides nothing here. mutmut prints each mutant id, so a hang is attributable, and a
        # run that the cap cuts still reports each function that it finished (`cut_run_finished`).
        _t0 = time.monotonic()
        _left = int(min(gate_rests(_t0 - _gate_t0, _prework_sec, GATE_BUDGET_SEC, GATE_STEP_SEC)))
        if _left <= 0:
            for g in globs:
                _refused_budget.append(
                    f"{g}: the gate budget was exhausted before this function could be mutated — "
                    f"not attempted, not a verdict — "
                    + gate_limit_note(_t0 - _gate_t0, _prework_sec, GATE_BUDGET_SEC, GATE_STEP_SEC)
                )
                print(f"    ⊘ {_refused_budget[-1]}", flush=True)
            continue
        # PRINTED BEFORE THE WORK, with every name. Printed after it, a hang is anonymous: run 35367452829
        # (#2624) showed "Generating mutants" and then 2 h 05 m of silence until exit 143.
        print(
            f"    ▸ {module}: mutating {len(globs)} function(s) in one run…  [{_left}s of the gate budget left]",
            flush=True,
        )
        for g in globs:
            print(f"      {g}", flush=True)
        # WALL BOUND: what is left of the gate budget is this invocation's cap. A cap that is hit
        # comes back with partial counts behind `timed_out`, and the gate refuses on it below.
        r = mut.run_one(module, only=tuple(globs), clean=_clean, timeout=max(1, _left), scope=frozenset(stems))
        # ── A MUTANT WHOSE COST IS A WAIT SPENDS A BOUND THAT NEVER COUNTED THE WAIT ─────────
        # mutmut's bound is derived from the CLEAN baseline, which never pays a wait only a mutant
        # can lengthen, so the mutant reads `timeout` however sensitive the suite is — and this
        # gate refuses on it. The row measured two real ones in `wt-cpdrop-hrn`: a
        # starved `should_stop` spent a 6.09 s bound on a 5 s grace, and a `None`
        # `subscribe_timeout_s` ran a 10 s hung read against a 3.21 s bound. Both killers fired
        # inside 0.7 s once the waits were bounded.
        #
        # So a timeout gets ONE retry at the wider bound, alone, inside what is left of the gate
        # budget. It is cheap because mutmut resets the TIMEOUT verdicts alone when the multiplier
        # changes and keeps every other one from cache: in the 13-mutant lab the retry cost 6.6 s
        # and settled all three. A retry that cannot produce a verdict leaves the first one
        # standing — a timeout the gate already refuses on is the cautious side.
        _tmo_of = {g: timed_out_in_scope(r.get("results") or "", g) for g in globs}
        _slow = tuple(g for g in globs if _tmo_of[g])
        _tmo = [m for g in _slow for m in _tmo_of[g]]
        if _tmo and not r.get("timed_out"):
            _left2 = int(min(gate_rests(time.monotonic() - _gate_t0, _prework_sec, GATE_BUDGET_SEC, GATE_STEP_SEC)))
            if _left2 <= 0:
                print(
                    f"    ⊘ {len(_tmo)} mutant(s) hit the {mut.TIMEOUT_MULTIPLIER}x bound and the "
                    f"gate budget is spent — no retry, so they stay UNDECIDED",
                    flush=True,
                )
            else:
                print(
                    f"    \N{ALARM CLOCK} {len(_tmo)} mutant(s) hit the {mut.TIMEOUT_MULTIPLIER}x "
                    f"bound; re-running them at {mut.WIDE_TIMEOUT_MULTIPLIER}x  [{_left2}s left]",
                    flush=True,
                )
                r2 = mut.run_one(
                    module,
                    only=_slow,
                    clean=_clean,
                    timeout=max(1, _left2),
                    timeout_multiplier=mut.WIDE_TIMEOUT_MULTIPLIER,
                    scope=frozenset(stems),
                )
                _dead = (
                    r2.get("error")
                    or r2.get("refused_memory")
                    or r2.get("generation_timed_out")
                    or r2.get("results_timed_out")
                    or r2.get("timed_out")
                    or not (r2.get("results") or "").strip()
                )
                if _dead:
                    print(
                        f"    ! the retry of {module} produced no verdict — the {len(_tmo)} timeout(s) stand",
                        flush=True,
                    )
                else:
                    _rout = retry_outcome(
                        _tmo, [m for g in _slow for m in timed_out_in_scope(r2.get("results") or "", g)]
                    )
                    _timeout_retry["retried"] += _rout["retried"]
                    for _k in ("settled", "stillTimingOut", "newlyTimingOut"):
                        _timeout_retry[_k] += _rout[_k]
                    print(
                        f"      the wider bound settled {len(_rout['settled'])} of {_rout['retried']}"
                        f"; {len(_rout['stillTimingOut']) + len(_rout['newlyTimingOut'])} still timing out",
                        flush=True,
                    )
                    # The SECOND run is the one that gets harvested: its results carry the settled
                    # mutants' real outcomes, and a mutant that SURVIVES the wider bound is a
                    # survivor that must block. Never read a kill off the retry counter (#3729).
                    r = r2
        # The wall time belongs to the RUN and every function shares it. A function's own cost is the test
        # time that mutmut recorded for its mutants, printed on its success line.
        _secs = time.monotonic() - _t0
        print(f"    {module}: the run took {_secs:.0f}s", flush=True)
        for g in globs:
            _attempted += 1
            if r.get("refused_memory"):
                _refused_memory.append(f"{g}: {r['refused_memory']}")
                print(f"    ⊘ {_refused_memory[-1]}", flush=True)
                continue
            if r.get("error"):
                print(f"    ! {g}: {r['error']}  [{_secs:.0f}s]", flush=True)
                continue
            # GENERATION FIRST, because the two outcomes are not the same verdict. A run killed in
            # generation decided NOTHING (NOT_RUN); a run that generated and then blew the wall cap
            # measured part of the diff (UNKNOWN). #3202 was the first and reported as neither — it was
            # cancelled by the runner with no verdict at all.
            if r.get("generation_timed_out"):
                _refused_generation.append(f"{g}: {r['generation_timed_out']}")
                print(f"    ⊘ {_refused_generation[-1]}", flush=True)
                continue
            if r.get("results_timed_out"):
                # THE THIRD WAY TO EXAMINE NOTHING, and the one that looked most like a pass: the run
                # finished, the mutants have outcomes on disk, and the pass that READS them did not
                # return. Before this it was an uncaught TimeoutExpired that discarded the whole record.
                _refused_results.append(f"{g}: {r['results_timed_out']}")
                print(f"    ⊘ {_refused_results[-1]}", flush=True)
                continue
            if r.get("timed_out") and not cut_run_finished(
                mmeta.decided_scan(mmeta.read_exit_codes(Path(r["work"]) / "mutants" / f"{module}.meta"), g),
                bool(r.get("reused_scratch")),
            ):
                _refused_budget.append(
                    f"{g}: hit the gate budget after {_secs:.0f}s — partial counts only "
                    f"({r.get('tail', '')[-120:].strip() or 'no output'}). A mutant that never ran "
                    f"is not a survivor and not a kill."
                )
                print(f"    ⊘ {_refused_budget[-1]}", flush=True)
                continue
            _ran += 1
            work = Path(r["work"])
            # §3 — run_one returned no error, but did mutmut actually TEST anything? A crash after
            # generation (a collection failure, a bad conftest) leaves the mutants recorded as null in the
            # meta and hands back a clean-looking run with no survivors. Count the DECIDED mutants for this
            # glob; zero means it dropped out while listed as covered — record it and refuse below, exactly
            # as the preflight does, rather than banking an empty survivor list as a pass.
            _tested = mmeta.tested_count(work, module, g)
            if _tested == 0:
                # ⚠️ AND THE SAME QUESTION ONE LAYER UP, BEFORE THE TWO CAUSES BELOW. `read_exit_codes`
                # returns `{}` for a meta that is absent, unreadable, malformed OR empty, and says so
                # deliberately — "either way, nothing was measured". Right for CREDITING and wrong
                # here: with no meta at all the branches below diagnose a CRASH AFTER GENERATION, and
                # if the meta is present and simply did not parse, that diagnosis is a statement about
                # mutmut when the failure is ours. `exit_codes_scan` keeps the two apart.
                _escan = mmeta.exit_codes_scan(work / "mutants" / f"{module}.meta")
                if _escan["present"] and not _escan["parsed"]:
                    _why_meta = (
                        "read_exit_codes read a meta it could not parse — 0 decided is this tool "
                        "failing to read mutmut's output, not mutmut failing to test"
                    )
                    print(f"    ⊘ {g}: NOT MEASURED — {_why_meta}  [{_secs:.0f}s]", flush=True)
                    _ran -= 1
                    _unmeasured.append(f"{g}: {_why_meta}")
                    continue
                # ⚠️ 0-tested has TWO causes and only one is a failure. A function with no mutable
                # operator generates nothing, and mutmut signals that by crashing rather than saying
                # so — refusing on it reds a rename or a docstring edit. Ask the mutants file which
                # case this is before deciding. (Measured: oxy_inventory.identity, 138 mutants in the
                # file, 0 under its glob, whole run refused.)
                # ⚠️ ASK WHETHER THE ZERO IS A MEASUREMENT BEFORE READING IT AS ONE. `generated_count`
                # returns 0 for a function with no mutable operator (benign), for a mutants file that
                # was never written (nothing was read), and for a file it read and could not recognise
                # the construct in — and for five weeks the third case was every coroutine in the tree,
                # taking the benign arm below. The scan carries the population it examined and mutmut's
                # own registration table as an independent count; `unmeasured_zero` reads both.
                _gscan = mmeta.generated_scan(_read_source(work / "mutants" / module), g)
                _why_unmeasured = unmeasured_zero(_gscan)
                if _why_unmeasured:
                    print(
                        f"    ⊘ {g}: NOT MEASURED — {_why_unmeasured}  [{_secs:.0f}s]",
                        flush=True,
                    )
                    _ran -= 1
                    _unmeasured.append(f"{g}: {_why_unmeasured}")
                    continue
                if _gscan["matched"] == 0:
                    # ⚠️ THE MESSAGE STATES WHAT IS KNOWN, NOT AN INFERRED CAUSE. mutmut generated
                    # nothing under this glob; WHY is not established here, and the two known causes
                    # are different findings. A function with no mutable operator is genuinely nothing
                    # to test. An `@property` is not — measured 2026-09-18, mutmut emits ZERO mutants
                    # for a property whose body is `return self.a + self.b`, a perfectly mutatable `+`.
                    # So for properties this is a limitation of the TOOL reported as a property of the
                    # CODE, and every `@property` body in the tree is consequently unmutated. Saying
                    # "no mutable operator" would assert a cause nobody checked — the same shape as
                    # the guard above, which asserted a benign outcome it could not distinguish.
                    # ⚠️ An `AssertionError: Filtered for specific mutants, but nothing matches` appears
                    # above this line and is EXPECTED: mutmut asserts on a filter matching nothing,
                    # `run_one` uses Popen so it reaches the log, and this tool reads the count and
                    # continues. Handled, not a crash.
                    # ⚠️ TWO CAUSES, ONE COUNT, AND ONLY ONE OF THEM IS "NOTHING TO TEST".
                    # mutmut emits no mutants for an `@property` at all — measured on a body of
                    # `return self.a + self.b`. So a zero here means either the function genuinely has
                    # no mutable operator (benign, examined, clean) or this tool cannot examine it.
                    # Saying "no mutable operator" for the second is a wrong diagnosis of a right
                    # number: it reports a limitation of the TOOL as a property of the CODE, and a
                    # reader takes it as coverage. Measured 2026-09-18: 45 properties in capture-host,
                    # all generating zero, 15 with genuinely mutatable bodies, and all 15 changed this
                    # quarter — so this is an active blind spot, not a theoretical one.
                    _dec = unmutatable_decorator(_msrc, source_function_of_glob(g))
                    if _dec:
                        print(
                            f"    ⊘ {g}: NOT EXAMINED — mutmut skips @{_dec}"
                            f"  [{_secs:.0f}s]"
                            f"\n      (it mutates by replacing a function with a trampoline, which a"
                            f" decorated function cannot be rebound to. Zero mutants whatever the body"
                            f"\n       contains — a blind spot, not a clean result.)",
                            flush=True,
                        )
                        _ran -= 1
                        _unexaminable.append(g)
                        continue
                    print(
                        f"    · {g}: mutmut generated 0 mutants under this glob — nothing to test"
                        f"  [{_secs:.0f}s]"
                        f"\n      (cause NOT established beyond 'not an @property'. The AssertionError"
                        f" above is expected.)",
                        flush=True,
                    )
                    # `_ran` was incremented on the way in; nothing actually ran, so give it back.
                    # Without this the run reports "every mutant on the changed functions was killed"
                    # over ZERO mutants — a claim of coverage that does not exist, which is the exact
                    # failure class this guard was added to remove. (Caught by the end-to-end, not by
                    # the unit tests: the counters are only visible in a real run.)
                    _ran -= 1
                    _nothing_to_mutate.append(g)
                    continue
                # NAME THE TEST THAT BROKE THE CLEAN RUN, when that is what happened. mutmut's baseline
                # failing is the population's failure, not this diff's: an order-dependent test that
                # passes alone and under xdist and fails in one sequential process (#2718's clock leak,
                # `2026-09-09-alert-poller-test-order-dependent`). Left unnamed, the refusal reads as a
                # verdict on the change — and it cost a full investigation cycle on #2715 to learn it
                # was not. The name is in `tail` the whole time; say it, and say whose failure it is.
                _cf = clean_run_failures(r.get("tail", ""))
                if _cf:
                    print(
                        f"    ! {g}: mutmut's CLEAN RUN failed before any mutant was tested — on "
                        f"{', '.join(_cf)}  [{_secs:.0f}s]"
                        f"\n      (that test is the covering set's, not this diff's: it passed alone or under"
                        f" xdist and failed in mutmut's one sequential process. Fix or quarantine THAT test;"
                        f" this glob was never examined — CLAUDE.md §4b.)",
                        flush=True,
                    )
                else:
                    # SAY HOW MANY, because "all null" over 2 keys and over 900 are different findings
                    # and the phrase alone does not separate them. `decided_scan` carries the population
                    # the zero was taken over: keys under this glob, and keys in the meta at all — the
                    # second distinguishes "mutmut tested nothing for this function" from "mutmut wrote
                    # a meta that has never heard of it".
                    _dscan = mmeta.decided_scan(mmeta.read_exit_codes(work / "mutants" / f"{module}.meta"), g)
                    print(
                        f"    ! {g}: mutants were generated but 0 tested — a crash after generation, not "
                        f"a clean run ({_dscan['underGlob']} key(s) under this glob, all null; "
                        f"{_dscan['examined']} in the meta)  [{_secs:.0f}s]",
                        flush=True,
                    )
                _ran -= 1
                _crashed.append(f"{g} (clean run failed on {', '.join(_cf)})" if _cf else g)
                continue
            # THE SUCCESS PATH, which printed nothing whatsoever before this. A function whose
            # mutants were all killed is the COMMON case, so the common case was the silent one — and
            # silence is what made a slow run indistinguishable from a healthy one. The count and the
            # elapsed are both here because either alone is ambiguous: 2 mutants in 600 s and 900
            # mutants in 600 s are different findings, and only the pair separates a wide sweep from a
            # slow one. That distinction is exactly what the granularity question needs and could not
            # get from the old log.
            _spent = mmeta.mutant_seconds(work / "mutants" / f"{module}.meta", g)
            _cost = "test time not recorded" if _spent is None else f"{_spent:.0f}s of test time"
            print(f"    ✓ {g}: {_tested} mutant(s) decided  [{_cost}]", flush=True)
            # ⚠️ `generated`, `decided` and `killed` were declared in `_counts` and ASSIGNED
            # NOWHERE, so every verdict this tool has ever emitted carried three zeros beside a
            # real `survived` — the impossible `generated: 0, decided: 0, survived: 26` block. All
            # three are measured here, from the same meta `_tested` comes from.
            #
            # 🔴 BUT NOT FROM `_tested` ITSELF. That count is "mutmut ran it" (any non-null exit code),
            # which is the right question for the §3 crash check above and the wrong one here: a
            # timeout, a skip and a "no tests" all carry a code and settle NOTHING, and the gate's own
            # `split_results` puts every one of them in UNDECIDED. Summing them into `decided` counted
            # one mutant twice — measured on #3654 (run 39184063166), where one timed-out mutant made
            # `decided + undecided` 191 over `generated` 190 and the verdict refused as
            # self-inconsistent instead of naming the timeout it had actually found.
            _counts["decided"] += mmeta.decision_count(work, module, g)
            _gen = mmeta.generated_count(work, module, g)
            if _gen is None:
                # ∅ ABSENCE-SURVEY f2f47e27c21e: the mutants file could not be read back, so this glob's
                # generated count was not taken — refused as unmeasured, never summed in as 0.
                _unmeasured.append(f"{g}: the mutants file could not be read back — its generated count was not taken")
            else:
                _counts["generated"] += _gen
            _counts["killed"] += mmeta.killed_count(work, module, g)
            # ── the GENERATED set, for REFUTED detection ────────────────────────────────────────
            # `mutmut results` lists survivors and not-checked ONLY — a KILLED mutant is absent from
            # it entirely, so an earlier draft's `": killed" in line` matched nothing and REFUTED could
            # never fire. Verified by reading the actual output rather than the token I assumed.
            # The generated set comes from mutmut's own mutants file instead, where every mutant is a
            # `def x_<func>__mutmut_N(`; `mutmut show` renders killed ones fine.
            # Paid ONLY for modules the equivalence file claims, so the common path is unchanged.
            if module in _equiv_pre:
                mfile = work / "mutants" / Path(module).name
                stem_re = re.compile(r"^def (" + re.escape(g.split(".", 1)[1].rstrip("*")) + r"\d+)\(", re.M)
                # The RAW exit codes live beside the mutants file as plain JSON, so no mutmut import
                # is needed: `mutants/<module>.meta` holds `exit_code_by_key`, keyed by the same
                # `<stem>.<mutant>` name built below. A mutant mutmut never settled is recorded `None`
                # ("not checked"), which is how absence becomes visible instead of looking like a kill.
                _ecbk: dict = {}
                try:
                    _ecbk = (
                        json.loads((work / "mutants" / (Path(module).name + ".meta")).read_text(encoding="utf-8")).get(
                            "exit_code_by_key"
                        )
                        or {}
                    )
                except (OSError, ValueError, AttributeError):
                    _ecbk = {}  # unreadable ⇒ every kill is UNTRUSTED, which fails closed
                try:
                    _full = [f"{stem_mod}.{gname}" for gname in stem_re.findall(mfile.read_text(encoding="utf-8"))]
                    _shows = mutant_shows(work, _full)
                    for full in _full:
                        k = diff_key(_shows.get(full, ""))
                        if k:
                            generated_keys.add(k)
                            generated_pairs.add((module, k))
                            _exit_by_key[k] = _ecbk.get(full)
                            _mutant_of_key[k] = full
                            _exit_by_pair[(k, full)] = _ecbk.get(full)
                            _work_of_mutant[full] = (module, work, _tests, _clean, frozenset(stems))
                except OSError:
                    pass  # no mutants file ⇒ nothing to enumerate, stay silent
            # EVERY line mutmut prints here is a mutant it did NOT kill (results() skips `killed`).
            # Keeping only `": survived"` silently dropped `timeout`/`suspicious`/`no tests`/`not
            # checked` — so a mutant that timed out under load vanished and the gate then reported
            # "every mutant on the changed functions was killed" about a mutant no test ever saw.
            # `split_results` inverts that: survivors are blocking, everything else is UNDECIDED, and
            # UNDECIDED is never killed and never refutes an equivalence entry.
            _split = split_results(r.get("results") or "")
            # 🔴 SCOPE THE HARVEST TO THE GLOB THAT WAS ACTUALLY RUN. `mutmut results` takes no glob
            # and enumerates the WHOLE workspace, so without this every mutant generated for a
            # function the diff never touched came back `not checked` and BLOCKED the run. Measured
            # over four refusals: 553/338/166/116 undecided, 100% `not checked` and 0% `timeout` —
            # never run, so nothing could time out. Counted, never silently dropped: a filter that
            # does not publish what it removed is the shape this gate exists to refuse.
            for _nm, _status in _split[UNDECIDED]:
                if not in_glob_scope(_nm, g):
                    _out_of_scope += 1
                    continue
                undecided.append({"mutant": _nm, "module": module, "status": _status})
            # 🔴 SCOPE THE SURVIVORS TO THE GLOB TOO. `mutmut results` takes no glob and enumerates
            # the WHOLE workspace, and the UNDECIDED loop above already filters on that — this one
            # did not, so with N globs every survivor was appended N TIMES. Measured on one run:
            # 26 entries against 12 distinct by `diff_key`, with `result.survived` reading 26 and
            # the `reason` string 12, and nothing saying which was the count.
            _in_scope = [name for name in _split[SURVIVED] if in_glob_scope(name, g)]
            _out_of_scope += len(_split[SURVIVED]) - len(_in_scope)
            _shows = mutant_shows(work, _in_scope)
            for name in _in_scope:
                # An unread show stays REQUIRED: no added line is no reason to put a survivor aside.
                show = _shows.get(name, "")
                sverdict, sdetail = string_only_verdict(show)
                if sverdict == STRING_ONLY:
                    # Recorded, not merely skipped: an equivalence entry may NAME this mutant, and a
                    # claim over a mutant we chose not to require is a counted outcome, not a missing
                    # measurement. Dropping it silently is what made the gate refuse over its own
                    # exclusion (exit 2, verdict UNKNOWN, on #3395).
                    not_required_keys.add(diff_key(show))
                    # 🔴 AND IT IS COUNTED AND NAMED, because this exclusion is unbounded. mutmut's
                    # string operator wraps EVERY literal in `XX…XX` sentinels, so the scan that reads
                    # "the changed token lies inside a string literal" fires for a log message, a dict
                    # KEY, a `strftime` pattern and a `join` separator alike — and a string value is
                    # behaviour (`functions_with_changed_ast` says so in as many words). Measured on
                    # #3654 at 76b7109b3: six excluded mutants, among them `"dropped_before"` →
                    # `"XXdropped_beforeXX"` on an exported record's key and the sampler's whole
                    # timestamp format, every one of them killable by a test that reads the value.
                    # The gate still does not REQUIRE them — that line is the owner's to move — but it
                    # no longer reports a pass without saying what it put aside.
                    _counts["notRequired"] += 1
                    verdict.setdefault("not_required", []).append(
                        {
                            "mutant": name,
                            "module": module,
                            "reason": sdetail,
                            "key": diff_key(show),
                            "file_line": mutant_file_line(show, _read_source(HERE / module), name),
                        }
                    )
                    continue  # log/prose mutation — deliberately not required
                if sverdict == INTERFACE_STRING:
                    # 🔴 REQUIRED, AND THEREFORE NOT ADDED TO `not_required_keys`. The mutant falls
                    # through to `survivors` below exactly like a code mutant, which is the whole
                    # ruling. It is recorded here so the reader can see WHICH rule of §5 placed it:
                    # a gate that newly demands a kill and does not say under which rule is a gate
                    # nobody can argue with.
                    verdict.setdefault("interface_string", []).append(
                        {
                            "mutant": name,
                            "module": module,
                            "reason": sdetail,
                            "key": diff_key(show),
                            "file_line": mutant_file_line(show, _read_source(HERE / module), name),
                        }
                    )
                    _counts["interfaceString"] += 1
                    print(f"  → {name}: {sdetail} — REQUIRED")
                if sverdict == EMPTY_DIFF:
                    # EXCLUDED, BUT NOT AS "string-only". A mutant that changes nothing is equivalent
                    # by construction, and until 2026-08-27 it was silently laundered through the
                    # string-only bucket — an exclusion the reader could not distinguish from a
                    # log-wording one. Recorded so the count is auditable rather than invisible.
                    verdict.setdefault("empty_diff", []).append({"mutant": name, "module": module})
                    not_required_keys.add(diff_key(show))
                    _counts["emptyDiff"] += 1
                    continue
                if sverdict == UNDECIDABLE:
                    # REFUSE LOUDLY. The literal scan is outside its documented competence, so any
                    # verdict here would be a guess — and guessing is how this gate shipped a wrong
                    # answer before. It is reported AND still required, never silently skipped.
                    print(f"  ⚠ {name}: {sdetail} — REQUIRED rather than guessed")
                    verdict.setdefault("undecidable", []).append({"mutant": name, "module": module, "reason": sdetail})
                # The 400-byte cap truncated the -/+ pair mid-line in the CI artifact, so the only
                # machine-readable record of WHAT changed had to be regenerated locally to be read.
                # The changed lines alone are small and complete — carry those in full.
                verdict["survivors"].append(
                    {
                        "mutant": name,
                        "module": module,
                        "key": diff_key(show),
                        "changed": diff_key(show),
                        # WHICH occurrence: the FILE line of the first changed line, null when it cannot
                        # be derived AND checked against the module's text.
                        "file_line": mutant_file_line(show, _read_source(HERE / module), name),
                        "diff": show[:400],
                        "work": str(work),
                    }
                )
        verdict["modules"][module] = sorted(stems)

    # §3 — a glob that returned no error but tested zero mutants dropped out silently: the module was
    # listed as covered and its survivors read empty, which is the exact false green this measures
    # against. Refuse if ANY glob did this, even when others ran cleanly — the mixed case the all-failed
    # check below cannot see (it fires only when NOTHING ran).
    # §3c — A COUNT THAT WAS NOT A MEASUREMENT. Refused before `_crashed` because it is the more
    # fundamental failure: `_crashed` at least knows that mutmut ran and tested nothing, while this
    # says the tool cannot trust its own arithmetic about what exists. UNKNOWN, not FAIL — there may
    # be no defect here at all — and not PASS, which is the arm this class of bug has always taken.
    if _unmeasured:
        print(f"\nmutate-diff: REFUSING — {len(_unmeasured)} glob(s) produced a count this tool cannot stand behind:")
        for _u in _unmeasured[:8]:
            print(f"      {_u}")
        if len(_unmeasured) > 8:
            print(f"      … and {len(_unmeasured) - 8} more")
        print(
            "  A zero that was reached without examining anything, or that disagrees with mutmut's own\n"
            "  registration table, is the absence of a measurement and not the measurement of an absence."
        )
        _ran_box[0] = _ran
        return emit(
            "UNKNOWN",
            f"{len(_unmeasured)} glob(s) produced an unmeasured count: {_unmeasured[0].split(': ', 1)[-1]}",
            2,
        )

    if _crashed:
        print(
            f"\nmutate-diff: REFUSING — {len(_crashed)} glob(s) recorded 0 tested mutants "
            f"({', '.join(_crashed)}). Each was listed as covered but its mutmut invocation crashed "
            "after generation, so an empty survivor list there means 'not checked', not 'all killed'."
        )
        print("  Deliberately not a pass: a gate that cannot see must not report green.")
        # AND IT MUST SAY SO IN THE OBJECT, NOT ONLY IN THE PROSE. This was the one terminal in
        # `main()` that returned an exit code without calling `emit` — every other refusal, and the
        # PASS, goes through it — so a run refused here produced NO `tepna.verdict/1` object and, with
        # `--json`, wrote no artifact. A consumer reading that file then saw the PREVIOUS run's
        # verdict, or nothing, for a run that refused: §🧾 exists for exactly this, and the §3
        # silent-drop-out is exactly the failure it exists to make machine-readable.
        _ran_box[0] = _ran
        _cstatus, _creason = crash_refusal_verdict(len(_crashed), _counts["decided"])
        return emit(_cstatus, _creason, 2)

    # Every invocation failed. The loop above prints each error and continues — right per glob (one
    # broken function must not hide the others), catastrophic in aggregate, because `blocking` is
    # then empty and the run prints success. Refuse for the same reason as the preflight: nothing
    # was tested, so nothing was shown. This is the layer the import check cannot cover.
    # A glob with nothing to mutate is counted in `_attempted` but is not a failure, so it must not
    # feed the all-or-nothing refusal either: otherwise a diff touching only unmutable functions reds.
    # ⚠️ THE BLIND SPOT IS NAMED IN THE SUMMARY, NOT ONLY PER FUNCTION. A run whose only output was a
    # per-glob line scrolls past; the count is what a reader carries away, and "0 survivors" over
    # functions this tool never opened is a coverage claim it has not earned. Measured 2026-09-18:
    # 45 properties in capture-host, all unmutatable by this tool, 15 with genuinely mutatable bodies,
    # and all 15 changed this quarter — so this line will fire on real diffs, not hypothetical ones.
    if _unexaminable:
        print(
            f"\n  ⊘ {len(_unexaminable)} changed function(s) were NOT EXAMINED — mutmut skips "
            f"decorated functions (except a lone @staticmethod/@classmethod):"
        )
        for _g in _unexaminable[:8]:
            print(f"      {_g}")
        if len(_unexaminable) > 8:
            print(f"      … and {len(_unexaminable) - 8} more")
        print(
            "    Their mutants were never generated, so nothing below speaks to them. This is a\n"
            "    limitation of the TOOL, not a finding about the code."
        )

    # THE BOUND THAT EXAMINED NOTHING TRAVELS WITH THE VERDICT, not only with the log. Set here, after
    # the module loop and before every return below, so no exit path can drop it: a reader of the JSON
    # must be able to tell a module whose pre-work was predicted and fitted from one whose stats pass
    # has never been measured, and the old factor made those two look identical.
    if _prework_unmeasured:
        verdict["preworkUnmeasured"] = _prework_unmeasured

    # EVERY CHANGED FUNCTION WAS ONLY MOVED. The line scan found functions, the AST cleared all of
    # them, and there is nothing behavioural to mutate — which is NOT_APPLICABLE with the rule named,
    # never PASS over a population of zero (§🧾: a PASS over `checked: 0` is invalid, and a reader
    # must be able to tell "nothing changed semantically" from "the gate examined nothing").
    if _ast_narrowed and not _attempted and not _pop["eligible"]:
        print(
            f"\nmutate-diff: {_ast_narrowed} function(s) were touched by the diff and are "
            "IDENTICAL in AST to the base — a formatter or a whitespace change moves lines it does "
            "not change."
        )
        print(
            "  Nothing behavioural was altered, so there is nothing to mutate. This is not a pass "
            "over an empty population: the population is empty BECAUSE the change is not semantic."
        )
        _ran_box[0] = _ran
        return emit(
            "NOT_APPLICABLE",
            f"{_ast_narrowed} changed function(s) have an identical AST to the base — no semantic change to mutate",
            0,
        )
    if (
        _nothing_to_mutate
        and not _ran
        and not _crashed
        and len(_nothing_to_mutate) == _attempted
        and not _refused_budget
        and not _refused_clean
    ):
        print(
            f"\nmutate-diff: {len(_nothing_to_mutate)} changed function(s) had no mutable operator — "
            "nothing to test, and nothing to conclude. Not a failure."
        )
        _ran_box[0] = _ran
        return emit(
            "NOT_APPLICABLE",
            f"{len(_nothing_to_mutate)} changed function(s) generated no mutants — nothing behavioural to test",
            0,
        )
    # ── EVERY module in scope carries a MODULE-level declaration, so nothing was mutated ────────
    # Fires only when NOTHING else ran and no other refusal is pending: a mixed diff falls through to
    # the normal logic, where the measured module's survivors still FAIL and the declared module's
    # functions are simply reported as `excluded`. This branch cannot clear a survivor because there
    # cannot be one — no mutant was generated, let alone tested.
    if (
        _declared_modules
        and not _ran
        and not _attempted
        and not _crashed
        and not _refused_budget
        and not _refused_clean
        and not _refused_memory
        and not _refused_generation
        and not _refused_results
    ):
        if a.record_unmeasured:
            _rows: list[dict] = []
            for _d in _declared_modules:
                _rows += declared_module_rows(_d["module"], _d["scoped"], _now_utc())
            if _rows:
                try:
                    _doc = json.loads(UNMEASURED_PATH.read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    _doc = {}
                UNMEASURED_PATH.write_text(
                    json.dumps(merge_unmeasured(_doc, _rows), indent=2, ensure_ascii=False) + "\n",
                    encoding="utf-8",
                )
                print(f"  ↳ recorded {len(_rows)} unmeasured row(s) → tools/{UNMEASURED_PATH.name}")
        _scoped_n = sum(len(d["scoped"]) for d in _declared_modules)
        _covers_n = sum(d["covers"] for d in _declared_modules)
        verdict["declaredModules"] = _declared_modules
        if a.json:
            Path(a.json).write_text(json.dumps(verdict, indent=2), encoding="utf-8")
        print(
            f"\nmutate-diff: NOT_APPLICABLE — every function this diff changed sits in a module with a "
            f"MODULE-level exclusion ({', '.join(d['module'] for d in _declared_modules)})."
        )
        print(
            f"  {_scoped_n} scoped function(s); the declaration(s) cover {_covers_n} function(s) in "
            f"all. Nothing was measured here and nothing is claimed about it."
        )
        print("  Decided in seconds rather than spending the budget to reach the same answer.")
        _ran_box[0] = _ran
        return emit(
            "NOT_APPLICABLE",
            (
                f"{_scoped_n} changed function(s) are in {len(_declared_modules)} module(s) declared "
                f"unmeasurable inside the gate budget, covering {_covers_n} function(s) in all — see "
                f"tools/{EXCLUSIONS_FILE} for the measurement and "
                "briefs/MUTATION-SCOPED-GENERATION-2026-09-28-BRIEF.md for what retires it"
            ),
            0,
        )
    if _attempted and not _ran:
        print(
            f"\nmutate-diff: REFUSING — all {_attempted} mutmut invocation(s) failed, so no mutant "
            "was generated or tested. The per-glob errors are above."
        )
        print("  Deliberately not a pass: a gate that cannot see must not report green.")
        _ran_box[0] = _ran
        return emit("NOT_RUN", f"all {_attempted} mutmut invocation(s) failed — nothing was generated or tested", 2)

    # ── the recorded classification ───────────────────────────────────────────────────────────
    # Applied to survivors ONLY, and only per-module, so an entry filed against a different file can
    # never reach this branch's verdict.
    equiv = load_equivalence()
    entries = [dict(e, module=m) for m, lst in equiv.items() for e in (lst or []) if m in verdict["modules"]]
    # ── A REFUTATION IS CORROBORATED OR IT IS NOT A REFUTATION ────────────────────────────────────
    # REFUTED instructs a reader to DELETE a recorded claim, so it is the one verdict here that
    # destroys work. It used to be derived from ABSENCE — generated and not a survivor — which is what
    # a reaped worker, a partial run and an unreported shard all look like. Worse, mutmut calls
    # pytest's exit 3 a kill ("internal error in pytest means a kill"), and contention produces exit 3
    # on a tree whose tests all pass: Heron measured 15 entries REFUTED with ZERO timeouts on a
    # contended run and the same 15 SURVIVING on a quiet one, deleted them, and nearly landed it.
    # So a kill must be a DETECTION (raw exit 1, never the status word) and must survive an isolated
    # re-run — and the re-run is judged for load too, because it meets the same contention.
    # NAMED `_detected_pairs`, and the name is load-bearing twice over. A kill here is a DETECTION,
    # never the status word — and the earlier name carried the word `trusted`, which CodeQL
    # classifies as a secret: every key reaching the verdict file then read as a credential written
    # in clear text (9 high alerts on #3511, all 31 flows sourced at this one line).
    _detected_pairs = {(k, full) for (k, full), ec in _exit_by_pair.items() if kill_is_a_detection(ec)[0]}
    verdict_survivor_keys = {sv.get("key") for sv in verdict["survivors"]}
    # 🔴 THE MODULE TRAVELS WITH THE KEY. This was a set of keys alone, while `entries` already carried
    # `module` — so a claim filed against `nightqc.py` matched an identical-text mutant in ANY other
    # module in scope, and the gate then re-ran that stranger's mutant to settle this claim. The ledger
    # holds 10 keys today that more than one module files (`nightqc.py` and `solid_night_inputs.py`
    # share two), so a diff over a pair of them reaches it. Heron reported it, board #10827, 2026-12-01.
    # An entry with NO key is dropped: `e.get("key", "")` put `""` in the set, and an empty key is an
    # absence, never a claim about the mutant whose changed text happens to be empty (§∅).
    # The decisions are `claims_to_corroborate` and `claim_covers`, which the gate's own suite covers.
    _claimed_pairs = claimed_pairs(entries)
    _claimed_keys = {_k for _m, _k in _claimed_pairs}

    _corroborated: set = set()
    _uncorroborated: list = []
    # DECLARED HERE because the corroboration loop below fills it too: a second vote that died in
    # pytest's own usage exit examined nothing, which is an unchecked claim and not a disagreement.
    _unchecked_after_isolation: list = []
    _witnessed_by: dict[str, list[str]] = {}
    # EVERY detected kill of a claimed key, not one per key: two mutants sharing a key are two
    # separate refutation questions and the earlier answer used to be overwritten by the later one.
    # THE FUNCTION COUNTS TOO: a claim on `build` got a second run for a mutant of `apply_link_states`
    # with the same changed line (board #28592). The split is `mutation_diff.claims_to_corroborate`.
    _again, _detected_elsewhere = claims_to_corroborate(
        _detected_pairs, lambda n: _work_of_mutant.get(n, (None,))[0], entries
    )
    for _k, _name in _again:
        _mod, _wk, _tst, _cln, _scp = _work_of_mutant.get(_name, (None, None, None, None, None))
        if not _name or _wk is None:
            _uncorroborated.append((_k, "the mutant could not be located for an isolated re-run"))
            continue
        print(f"  ↻ a recorded claim would be REFUTED — re-running {_name} alone to corroborate", flush=True)
        # THE SECOND VOTE AND ITS WITNESS COME FROM ONE PROCESS THIS LINE STARTED. They used to come
        # from `mut.run_one(..., reuse=True)` followed by a read of `exit_code_by_key` out of the
        # REUSED work tree's `.meta` — a file the FIRST sweep wrote. Nothing cleared the key and
        # nothing checked the file had moved, so a re-run that died before pytest recorded anything
        # left the first sweep's exit code to answer as the second vote. Measured on #6328: 8 of 8
        # claimed keys printed the corroboration line after every re-run died of pytest exit 4.
        # Residue `2026-11-30-a-refutation-reads-its-second-vote-from-the-first-sweeps-file`.
        # NO MUTANT IN THE FOLDER, NO VOTE. A run over the plain module can only pass (board #28592).
        if _none := witness_has_no_mutant(_wk, _mod, _name):
            _unchecked_after_isolation.append((_k, _none))
            print(f"    ⊘ UNCHECKED — {_none}", flush=True)
            continue
        # The second run skips the same single tests as the sweep. Such a test can fail in the copy for
        # its own reason, and that failure would read as a kill.
        _second, _witnesses = witness_run(_wk, [*_tst, *deselect_args()], _name)
        _ok, _why = refutation_witnessed(_exit_by_pair.get((_k, _name)), _second, _witnesses)
        if _ok:
            # THE PAIR, so `classify` can tell a kill in this function from a kill in a sibling that
            # happens to carry the same changed line.
            _corroborated.add((_k, function_of_mutant(_name)))
            _witnessed_by[_k] = _witnesses
            print(
                f"    ✓ corroborated: killed again in isolation by {', '.join(_witnesses[:3])}"
                + (f" and {len(_witnesses) - 3} more" if len(_witnesses) > 3 else ""),
                flush=True,
            )
        elif _blind := witness_could_not_look(_second):
            # NOT A VOTE. `_uncorroborated` presumes the re-run looked and disagreed; this one never
            # collected a test, so the claim is UNCHECKED and the gate reports the absence (§∅).
            _unchecked_after_isolation.append((_k, _blind))
            print(f"    ⊘ UNCHECKED — {_blind}", flush=True)
        else:
            _uncorroborated.append((_k, _why))
            print(f"    ⊘ NOT refuted — {_why}", flush=True)
    # ── A CLAIMED MUTANT WITH NO RESULT GETS ONE RUN ALONE BEFORE ANYTHING IS CONCLUDED ───────────
    # The sweep can leave a claimed key with no exit code: a reaped worker, a partial run, a shard that
    # never reported. That state is indistinguishable from "we never asked", so ASK — one mutant, in the
    # work tree it was generated in, the same `run_one(reuse=True)` path the kill-corroboration above
    # uses. Only a key still unresolved AFTER that is deterministic, and only then is it bucketed.
    #
    # It is cheap because it is rare and narrow: it runs for claimed keys only, never for the thousands
    # of unclaimed mutants, and a claim with no result is already the exceptional case.
    _settled_late: dict = {}
    for _k in sorted(_claimed_keys & generated_keys):
        if _k in verdict_survivor_keys or any(_p[0] == _k for _p in _corroborated) or _exit_by_key.get(_k) is not None:
            continue
        if _k in not_required_keys:
            continue  # excluded on purpose — a different state, handled by `claimed_not_required`
        _name = _mutant_of_key.get(_k)
        _mod, _wk, _tst, _cln, _scp = _work_of_mutant.get(_name, (None, None, None, None, None))
        if not _name or _wk is None:
            _unchecked_after_isolation.append((_k, "the mutant could not be located for an isolated run"))
            continue
        if not claim_covers(_k, _mod, _claimed_pairs):
            # `_mutant_of_key` keeps ONE mutant per key, so the mutant left under a shared key can
            # belong to a module that filed no claim on it. Settling the key off that stranger's run
            # answers the wrong question; leaving it unsettled fails closed into `not_decided`, which
            # refuses rather than answers.
            continue
        print(f"  ↻ a recorded claim has no result — running {_name} alone to settle it", flush=True)
        try:
            mut.run_one(_mod, only=_name, tests_override=_tst, clean=_cln, reuse=True, scope=_scp)
            _ec = (
                json.loads((_wk / "mutants" / (Path(_mod).name + ".meta")).read_text(encoding="utf-8"))
                .get("exit_code_by_key", {})
                .get(_name)
            )
        except (OSError, ValueError, AttributeError, KeyError, subprocess.SubprocessError):
            _ec = None  # an unreadable isolated run settles NOTHING, so fail closed into the bucket
        if _ec is None:
            _unchecked_after_isolation.append(
                (_k, "generated, and still no result after one isolated run — deterministically unchecked")
            )
        else:
            # THE MODULE TRAVELS WITH THE EXIT CODE. The survivor built below used to read its
            # module out of a map keyed on the diff text, which is last-write-wins,
            # so a shared key labelled the survivor with the LAST module generated. `_mod` here came
            # from `_work_of_mutant[_name]` and `claim_covers` has already matched it to the claim,
            # so it is the module this isolated run actually ran in.
            _settled_late[_k] = (_ec, _mod)
            _exit_by_key[_k] = _ec
            print(f"    ✓ settled in isolation: exit {_ec}", flush=True)
    if _settled_late:
        # A late survivor must JOIN the survivors, or settling it would have hidden it.
        for _k, (_ec, _mod_of_k) in _settled_late.items():
            if _ec == 0:
                # `mutant` is carried because `classify` reads the survivor's FUNCTION off it; a
                # survivor with no mutant name has no function, and a function-qualified entry then
                # does not match it, which fails closed rather than excusing it.
                verdict["survivors"].append({"key": _k, "module": _mod_of_k, "mutant": _mutant_of_key.get(_k)})

    cls = classify(
        entries,
        verdict["survivors"],
        _corroborated,
        generated=generated_pairs,
        not_required=not_required_keys,
        unchecked=dict(_unchecked_after_isolation),
        baseline=load_survivor_baseline(a.base),
        detected_elsewhere=_detected_elsewhere,
    )
    # SET BESIDE THE SPLIT, not beside the print. `emit` reads `_blame` on every exit below this
    # line, and a counter filled next to the prose that reports it is the shape that shipped a
    # `NameError` from three early returns (`tests/test_mutate_diff_emit_scope.py`).
    _blame["inherited"] = len(cls["inherited"])
    if _uncorroborated:
        verdict["uncorroborated_refutations"] = [{"key": k, "why": w} for k, w in _uncorroborated]
    if _witnessed_by:
        # THE EVIDENCE, not a count. A REFUTED verdict asks a reader to delete a recorded
        # equivalence claim, and until this line the record carried one integer per mutant and no
        # test name, so nobody could tell a real detection from a run that died before collection
        # (residue `2026-11-30-a-corroborated-refutation-records-no-failing-test`).
        verdict["refutation_witnesses"] = [{"key": k, "tests": v} for k, v in sorted(_witnessed_by.items())]
    verdict["classification"] = {
        k: [{kk: vv for kk, vv in x.items() if kk != "work"} for x in v] for k, v in cls.items()
    }

    if a.json:
        Path(a.json).write_text(json.dumps(verdict, indent=2), encoding="utf-8")

    for e in cls["orphaned"]:
        # ⚠️ `.get`, NOT `e['key']`. `classify` above reads the key with `.get("key", "")`, so an entry
        # WITHOUT one is tolerated there — classified orphaned, since "" matches no generated mutant —
        # and then crashed HERE on the direct subscript. The two halves disagreed about whether a
        # malformed entry is survivable.
        #
        # It is reachable and it fired: this file's entries are matched on the whitespace-normalised
        # DIFF (`diff_key`), but the JS sibling's entries are shaped `{line, op, before}`, and 422 of
        # the 424 entries carry that shape. They never crash only because entries are filtered to the
        # modules THIS diff touched — so the landmine waits for the first PR that both adds a
        # Python-side entry and changes that module. That was #1681, and it took the gate down with a
        # KeyError instead of reporting the malformed entry.
        #
        # A gate that CRASHES reports nothing at all: no survivor list, no verdict, and a red check
        # whose log is a traceback. That is strictly worse than the orphan it was trying to describe.
        k = e.get("key")
        shown = (
            repr(k[:90])
            if k
            else (
                f"<entry has no `key` — it carries {sorted(x for x in e if x != 'module')}. "
                f"This file matches on the whitespace-normalised diff; see _README>"
            )
        )
        # ⚠️ THERE IS A THIRD CAUSE, and it is the COMMON one in a diff-scoped run. Entries are
        # filtered to the modules this diff touched, but mutants are generated only for the FUNCTIONS
        # it changed — so every entry filed against another function in the same module matches
        # nothing, forever, through no fault of its own. Measured: two `load_rows` entries fired on a
        # PR that changed only `make_row`, and they would fire on every future PR touching that file.
        # A warning that cannot be acted on is the "trains people to ignore it" failure this file's
        # own header names, so the three causes are now distinguished instead of merged.
        #
        # The discriminator is cheap and needs no scope plumbing: if the entry's `before` text is
        # STILL PRESENT in the module, the line did not move and the entry is not stale — it is
        # simply out of scope for this diff. ⚠️ Read it the way `diff_key` WROTE it: the key is
        # whitespace-normalised, so a raw substring test over the source missed every line the source
        # spaces differently, and ruff's two spaces before an inline comment are exactly that. See
        # `entry_before_in_source`, which measured 8 entries misreported as orphaned.
        try:
            module_source = (HERE / e["module"]).read_text(encoding="utf-8")
        except OSError:
            module_source = ""
        in_source = entry_before_in_source(k, module_source)
        if in_source:
            print(
                f"  out-of-scope equivalence entry ({e['module']}): {shown} — its line is unchanged "
                "in the module but its function is not in this diff, so no mutant was generated for "
                "it. Not stale, and nothing to do."
            )
        else:
            print(
                f"  ORPHANED equivalence entry ({e['module']}): no generated mutant matches "
                f"{shown} — the line moved, or the entry is malformed. It excuses nothing until "
                "re-verified."
            )
    for e in cls["excused"]:
        print(f"  excused ({e['class']}): {e['key'][:80]} — {e.get('why', '')[:120]}")

    # UNPROVEN is NOT excused and NOT a gap — it is an entry whose claim has not been SHOWN. Reported
    # separately, and loudly, because merging it into either bucket loses the one fact that matters:
    # the mutant may well be equivalent, and nobody has demonstrated it on the only input that could.
    for e in cls.get("unproven", []):
        print(f"  ⚠ UNPROVEN ({e['class']}): {e['key'][:80]}")
        print(f"     {e.get('why', '')}")
        print("     Construct that boundary and put it in the entry's `probe`, or the claim stands unshown.")

    # ── A CLAIM OVER A MUTANT WE CHOSE NOT TO REQUIRE IS COUNTED, NOT REFUSED ─────────────────────
    # Printed before the refusal block because it used to BE the refusal block: these claims reached
    # `not_decided` and took the whole run to exit 2 over mutants this gate had already excluded. It is
    # not a failure (nothing is unmeasured), not a pass (the claim demonstrated nothing here), and not
    # silence (a reader must be able to see that an entry did no work).
    if cls.get("claimed_not_required"):
        print(
            f"\n  {len(cls['claimed_not_required'])} recorded claim(s) name a mutant this run does not "
            "require (string-only or empty diff) — counted, and excusing nothing here:"
        )
        for e in cls["claimed_not_required"]:
            print(f"    · {e['key'][:96]}")
        print(
            "    These are NOT unmeasured: the mutant was dropped from the required set before any "
            "equivalence question arose. The entries stand and no deletion is owed by this run."
        )

    # ── A CLAIM THE RUN NEVER SETTLED IS UNKNOWN, NEVER FAIL (§🧾) ────────────────────────────────
    # Two shapes reach here, and neither is evidence against the entry:
    #   · `not_decided` — the mutant was generated and never settled. A reaped worker, a partial run
    #     and a shard that never reported all look like this, and all three used to read REFUTED.
    #   · an UNCORROBORATED kill — killed once, and the isolated re-run did not agree. The re-run
    #     meets the same contention, so "not a survivor on the second try" is not a second vote.
    # Reported BEFORE the refuted block on purpose: a run that could not settle one claimed mutant has
    # not earned the right to call another claim wrong.
    if cls.get("claimed_unchecked"):
        print(
            f"\n  {len(cls['claimed_unchecked'])} recorded claim(s) are CLAIMED-UNCHECKED — generated, and "
            "still no result after one isolated run each:"
        )
        for e in cls["claimed_unchecked"]:
            print(f"    ⊘ {e['key'][:96]}")
        print(
            "    Counted, never a refusal and never a PASS. This is a measurement about the GATE, not\n"
            "    about the entry: the claim is neither shown nor refuted, and no deletion is owed.\n"
            "    The same claim coming back unchecked across runs is a gate defect to file."
        )

    if cls["not_decided"] or _uncorroborated:
        _n = len(cls["not_decided"]) + len(_uncorroborated)
        print(
            f"\nmutate-diff: REFUSING to judge {_n} recorded claim(s) — this run never settled the "
            f"mutant(s) they name:\n"
        )
        for e in cls["not_decided"]:
            print(f"  ⊘ {e['module']}  {e['key'][:104]}")
            print(f"     {e.get('why', '')}")
        for _k, _w in _uncorroborated:
            print(f"  ⊘ {_k[:104]}")
            print(f"     {_w}")
        print(
            "\n  NOT a refutation and NOT an excuse: nothing was measured about these, so the entries\n"
            "  stand and no deletion is owed.\n"
            # 🔴 THIS USED TO SAY "Re-run on a quiet box; a contended run cannot settle them", and that
            # was REFUTED by measurement (2026-10-11, #3395): a quiet local run under the rig lock
            # reproduced the identical verdict over the identical two claims. Those two turned out to be
            # a different state entirely — mutants this gate excludes as string-only — and they now go
            # to `claimed_not_required` above. What is left here is genuinely undecided, so the advice
            # names what the tool does rather than a remedy it cannot promise.
            "  A genuinely undecided mutant is one the run generated and no result came back for: a\n"
            "  reaped worker, a partial run, an unreported shard. Re-running MAY settle it; if the same\n"
            "  claim comes back undecided twice, that is a gate defect to file, not a flake to retry —\n"
            "  and it is never grounds to touch the entry.\n"
            "  ⚠️ Deleting an entry on this output would be deleting a claim nobody tested."
        )
        # THE OTHER SURVIVORS PRINT HERE TOO. This exit ends the run before the survivor report, and
        # the author then repaired them one run later (board #28592).
        _blame["blocking"] = len(cls["unclassified"]) + len(cls["real_gap"])
        if _blame["blocking"]:
            print(f"\n  {_blame['blocking']} other mutant(s) survived in this run, and each one blocks as well:")
            for _ln in survivor_report(cls["unclassified"], cls["real_gap"]):
                print(_ln)
        _ran_box[0] = _ran
        return emit(
            "UNKNOWN",
            f"{_n} recorded equivalence claim(s) name a mutant this run never settled — unmeasured, not refuted",
            0 if a.report_only else 2,
        )

    # REFUTED is an ERROR, not a note: it is the one way a stale file could hide a real gap.
    if cls["refuted"]:
        print(
            f"\nmutate-diff: {len(cls['refuted'])} equivalence entr(y/ies) REFUTED — the mutant was "
            f"KILLED, so a distinguishing input exists and the claim is wrong:\n"
        )
        for e in cls["refuted"]:
            print(f"  ── {e['module']}  {e['key'][:110]}")
            print(f"     claimed: {e.get('class')} — {e.get('why', '')[:140]}")
        print(
            "\n  Fix the ENTRY, never the test that killed it. Delete it, or reclassify it as real-gap\n"
            "  with the evidence that changed."
        )
        _ran_box[0] = _ran
        _counts["refuted"] = len(cls["refuted"])
        return emit(
            "FAIL",
            f"{len(cls['refuted'])} equivalence entr(y/ies) REFUTED — the mutant was killed, so the recorded claim is wrong",
            0 if a.report_only else 1,
        )

    _refusal = None  # set under --report-only when a refusal has already been emitted; ONE verdict per run
    # UNDECIDED BLOCKS, and says so before the survivor report. A mutant mutmut could not settle
    # (timeout, suspicious, no tests, not checked) was never seen by a test, so "every mutant was
    # killed" is not a claim this run is entitled to make. Reported as its own class rather than
    # folded into survivors: a survivor means "a test COULD see this and none does", an undecided
    # means "nobody knows", and they want different responses.
    # REPORTED UNCONDITIONALLY, AND THAT PLACEMENT IS THE POINT. Inside the undecided branch this
    # line
    # would go silent in the one case that matters most — every undecided mutant out of scope, so the
    # run PASSES and nobody is told a filter ran at all. A filter that publishes its count only when
    # something survives it is not publishing a denominator.
    if _out_of_scope:
        print(
            f"\n  note: {_out_of_scope} undecided mutant(s) excluded as OUT OF SCOPE — `mutmut "
            "results` takes no glob and lists the whole workspace, including functions this diff\n"
            "  never touched. They were never run, so they are not evidence either way."
        )
    # UNCONDITIONAL, for the reason the note above gives: a retry that settled EVERY timeout leaves
    # `undecided` empty, so a count printed only inside that branch would go silent in exactly the run
    # where the bound was the whole story. And a SETTLED mutant is not a clean bill of health — it says
    # a wait in that function's covering set is unsized, which is the repair the row asks for
    # (`memory/size-a-waiting-fixture-against-the-mutant`). The retry buys the verdict, not the fix.
    if _timeout_retry["retried"]:
        print(
            f"\n  bound: {_timeout_retry['retried']} mutant(s) hit the {mut.TIMEOUT_MULTIPLIER}x "
            f"per-mutant bound and were re-run once at {mut.WIDE_TIMEOUT_MULTIPLIER}x, which is "
            f"mutmut's own default.\n"
            f"  {len(_timeout_retry['settled'])} settled either way, "
            f"{len(_timeout_retry['stillTimingOut'])} still timed out, "
            f"{len(_timeout_retry['newlyTimingOut'])} timed out only under the wider bound.\n"
            "  A settled one means a grace, sleep or timeout in its covering tests is unsized — size\n"
            "  the wait against the MUTANT that removes it, not against the bound under test."
        )
        for _nm in _timeout_retry["settled"][:6]:
            print(f"    ── settled at the wider bound: {_nm}")
        if len(_timeout_retry["settled"]) > 6:
            print(f"    … and {len(_timeout_retry['settled']) - 6} more")
    if undecided:
        by_status: dict[str, list[dict]] = {}
        for u in undecided:
            by_status.setdefault(u["status"], []).append(u)
        print(
            f"\nmutate-diff: REFUSING — {len(undecided)} mutant(s) UNDECIDED, so this run cannot say "
            f"they were killed:\n"
        )
        for st, items in sorted(by_status.items()):
            print(f"  {st}: {len(items)}")
            for u in items[:6]:
                print(f"    ── {u['module']}  {u['mutant']}")
            if len(items) > 6:
                print(f"    … and {len(items) - 6} more")
        # WHICH FUNCTIONS, not just how many. A total plus six samples cannot separate the two cases
        # that need opposite responses: all of them in ONE function points at that function's mutants,
        # spread across SEVERAL points at the runner. Measured 2026-09-18 across three PRs the gate
        # refused (116, 553 and a 145-min kill), nobody could tell which shape any of them was.
        _dist = undecided_by_function(undecided)
        print("\n  by function:")
        for _fn, _n in _dist[:8]:
            print(f"    {_n:>5}  {_fn}")
        if len(_dist) > 8:
            print(f"    … and {len(_dist) - 8} more function(s)")
        # ⚠️ `timeout_multiplier` DELIBERATELY NOT RECOMMENDED HERE, and this line used to recommend it.
        # An UNDECIDED mutant was never observed by a test; raising the bound until it fits converts
        # "not measured" into "passed" without anyone learning which mutants moved — the fabricated-pass
        # shape this whole refusal exists to prevent, arrived at through the tool's own advice.
        # And it does not even fit the evidence: the three refusals above ran 145 min, 2m53s and ~1 min,
        # so a bound is not what separates them.
        # ⚠️ THE REMEDY IS CONDITIONED ON THE STATUSES ACTUALLY PRESENT, and it used to be
        # unconditional. "Re-run under less load" is LOAD advice, and it was printed on refusals that
        # were 100% `not checked` and 0% `timeout` — measured over four runs (553/338/166/116). Load
        # was never the variable there, and this is the first line anyone reads and acts on, so the
        # gate refused honestly and then misdirected the fix. `by_status` is three lines above; not
        # consulting it was the same defect as a diagnostic that names a cause the code did not check.
        _load_shaped = sorted({"timeout", "suspicious"} & set(by_status))
        print(
            "\n  An UNDECIDED mutant was never seen by a test — it is UNMEASURED, not killed, and no\n"
            "  bound can turn one into the other."
        )
        if _load_shaped:
            print(
                f"  {', '.join(_load_shaped)} present ⇒ load or the runner is in play. Re-run under less\n"
                "  load. If the same functions keep appearing above, the cause is in those mutants;\n"
                "  if it moves around, look at the runner."
            )
        else:
            print(
                f"  No load-shaped status here ({', '.join(sorted(by_status))} only) — re-running under\n"
                "  less load will NOT change this. These mutants were never executed at all, so look at\n"
                "  what selected them, not at how long they were given."
            )
        print(
            "  Do NOT raise `timeout_multiplier` to clear this: it would report a pass for mutants\n"
            "  nobody measured, which is precisely what this refusal is here to stop."
        )
        # ⚠️ AND THE GATE HAS ALREADY WIDENED THE BOUND ONCE, which is NOT the thing forbidden above.
        # The forbidden move is a human tuning the knob against a refusal until it clears: the bound
        # then comes from the data it judges, and nobody learns which mutants moved. The retry differs
        # on three counts — the wider bound is mutmut's OWN default, pre-stated and never tuned here;
        # it runs once and names the mutants; and the second run is re-harvested, so a mutant that
        # SURVIVES the wider clock blocks like any other survivor. A `timeout` still listed above has
        # therefore already had that bound, and a wider one is not what it needs. The count itself is
        # printed UNCONDITIONALLY above, for the reason the out-of-scope note gives.
        if _timeout_retry["retried"]:
            print("  Every `timeout` above has already had the wider bound; it is unmeasured at both.")
        _note = report_only_refusal_note(a.report_only)
        if _note:
            print(_note)
        _ran_box[0] = _ran
        _u = emit(
            "UNKNOWN",
            f"{len(undecided)} mutant(s) UNDECIDED ({', '.join(sorted(set(u['status'] for u in undecided)))}) — never observed by a test, so this run cannot say they were killed",
            2,
        )
        if not a.report_only:
            return _u
        _refusal = _u

    # ── the GENERATION refusal — before the others, because it is the one that examined NOTHING ──
    if _refused_generation:
        verdict["refused_generation"] = _refused_generation
        verdict["prework_sec"] = round(_prework_sec, 1)
        if a.json:
            Path(a.json).write_text(json.dumps(verdict, indent=2), encoding="utf-8")
        print(
            f"\nmutate-diff: REFUSING — mutant GENERATION did not finish for {len(_refused_generation)} "
            f"function(s), so no mutant ran:"
        )
        for w in _refused_generation:
            print(f"  ⊘ {w}")
        print(
            "  This is NOT a verdict on the diff and NOT a slow mutation pass — the phase that writes\n"
            "  the mutants never completed, so nothing was killed and nothing survived. Do NOT raise\n"
            "  the budget to clear it: mutmut generates the WHOLE module's population before the first\n"
            "  mutant and takes no name filter, so a one-function diff pays for every function. The\n"
            "  fix is to scope GENERATION or to mutate a smaller unit."
        )
        _note = report_only_refusal_note(a.report_only)
        if _note:
            print(_note)
        _ran_box[0] = _ran
        # NOT_RUN, not UNKNOWN: §🧾 spells "examined nothing" NOT_RUN, and a generation that never
        # finished decided exactly zero mutants. `decided > 0` cannot happen on this path (the glob is
        # skipped before any verdict is banked), and if it ever did the reason would say so.
        _g = emit(
            "NOT_RUN" if _counts["decided"] == 0 else "UNKNOWN",
            f"mutant generation did not finish for {len(_refused_generation)} function(s); "
            f"{_counts['decided']} mutant(s) decided",
            2,
            phase="generation",
        )
        if not a.report_only:
            return _g
        _refusal = _g

    # ── the RESULTS refusal — the mutants ran and nobody read them, which is still examined-nothing ──
    if _refused_results:
        verdict["refused_results"] = _refused_results
        verdict["prework_sec"] = round(_prework_sec, 1)
        if a.json:
            Path(a.json).write_text(json.dumps(verdict, indent=2), encoding="utf-8")
        print(
            f"\nmutate-diff: REFUSING — the mutants ran but `mutmut results` never returned for "
            f"{len(_refused_results)} function(s), so no outcome was read:"
        )
        for w in _refused_results:
            print(f"  ⊘ {w}")
        print(
            "  This is NOT a verdict on the diff. The per-mutant outcomes are on disk and were never\n"
            "  read, so this run cannot say a mutant was killed OR that one survived. Unlike the\n"
            "  generation refusal there is nothing to scope down: a results read is a file walk, so a\n"
            "  bound this pass cannot meet means the scratch is unreadable or something is still\n"
            "  writing to it — check for an orphan before raising the cap."
        )
        _note = report_only_refusal_note(a.report_only)
        if _note:
            print(_note)
        _ran_box[0] = _ran
        _r = emit(
            "NOT_RUN" if _counts["decided"] == 0 else "UNKNOWN",
            f"`mutmut results` did not return for {len(_refused_results)} function(s); "
            f"{_counts['decided']} mutant(s) decided",
            2,
            phase="results",
        )
        if not a.report_only:
            return _r
        _refusal = _r

    # ── the RED-BASELINE refusal — ahead of every other cause, because it precedes them ─────────
    # A module whose own clean run fails cannot be mutated at all: mutmut reads "the covering tests
    # fail with this mutant" as a kill, and they already fail without it. So the arithmetic reports
    # every mutant killed over a population nothing discriminated. This block is why the gate can no
    # longer answer PASS there — measured on #3704, where three red baselines printed their failure
    # and the verdict said PASS, exit 0, over 14 survivors nobody saw.
    if _refused_clean:
        verdict["refused_clean_run"] = _refused_clean
        if a.json:
            Path(a.json).write_text(json.dumps(verdict, indent=2), encoding="utf-8")
        print(
            f"\nmutate-diff: REFUSING — {len(_refused_clean)} module(s) were NOT mutated because "
            f"their own clean baseline failed first:"
        )
        for w in _refused_clean:
            print(f"  ⊘ {w}")
        print(
            "  A PASS over a red baseline is ARITHMETIC, not measurement: mutmut calls a mutant\n"
            "  killed when the covering tests fail with it applied, and those tests already fail\n"
            "  without it. Nothing above about modules whose baseline was GREEN is withdrawn. Do NOT\n"
            "  reach for a mutation flag to clear this — read the FAILED/ERROR lines printed with the\n"
            "  clean run, fix or quarantine that test, and run the gate again."
        )
        _note = report_only_refusal_note(a.report_only)
        if _note:
            print(_note)
        _ran_box[0] = _ran
        _cstatus, _creason = clean_run_exhaustion_verdict(len(_refused_clean), _counts["decided"])
        _cb = emit(_cstatus, _creason, 2)
        if not a.report_only:
            return _cb
        _refusal = _cb

    # ── the MEMORY refusal — same placement and same reasoning as the budget refusal below ───────
    if _refused_memory:
        verdict["refused_memory"] = _refused_memory
        if a.json:
            Path(a.json).write_text(json.dumps(verdict, indent=2), encoding="utf-8")
        print(
            f"\nmutate-diff: REFUSING — {len(_refused_memory)} function(s) were NOT mutated because "
            f"the projected memory does not fit:"
        )
        for w in _refused_memory:
            print(f"  ⊘ {w}")
        print(
            "  Refused BEFORE starting, on purpose. A run that begins and is reaped under box\n"
            "  memory pressure reports nothing AND takes other sessions' gates with it. Do NOT\n"
            "  raise the cap to clear this: measure the RSS factor the refusal printed, or mutate\n"
            "  a smaller unit."
        )
        _note = report_only_refusal_note(a.report_only)
        if _note:
            print(_note)
        _ran_box[0] = _ran
        _mstatus, _mreason = memory_exhaustion_verdict(len(_refused_memory), _counts["decided"])
        _mb = emit(_mstatus, _mreason, 2)
        if not a.report_only:
            return _mb
        _refusal = _mb

    # ── the budget refusal — after the survivor report has been recorded, before the verdict ─────
    # Whatever DID run is reported above and in the JSON; what did NOT run is named here. A refused
    # module or glob was never examined, so this run cannot say its mutants were killed — the same
    # honesty as UNDECIDED, one level up: not "too slow", but "not measured, and here is why".
    if _refused_budget:
        verdict["refused_budget"] = _refused_budget
        if a.json:
            Path(a.json).write_text(json.dumps(verdict, indent=2), encoding="utf-8")
        _limit_note = gate_limit_note(time.monotonic() - _gate_t0, _prework_sec, GATE_BUDGET_SEC, GATE_STEP_SEC)
        print(
            f"\nmutate-diff: REFUSING — {len(_refused_budget)} module(s)/function(s) were NOT mutated "
            f"inside the gate limits ({GATE_BUDGET_SEC}s of mutation, {GATE_STEP_SEC}s for the step):"
        )
        for w in _refused_budget:
            print(f"  ⊘ {w}")
        print(f"  The {_limit_note}; {_counts['decided']} mutant(s) decided.")
        print(
            "  A refusal is a verdict with a reason; the run that used to die here with exit 143 was not.\n"
            "  Nothing above about the functions that DID run is withdrawn — only the refused ones are\n"
            "  unmeasured. Do NOT raise GATE_BUDGET_SEC to clear this: measure the selection's clean run\n"
            "  and the trace factor it multiplies, then change the number that was wrong."
        )
        _note = report_only_refusal_note(a.report_only)
        if _note:
            print(_note)
        _ran_box[0] = _ran
        # NOT_RUN vs UNKNOWN, decided by whether a single mutant was DECIDED — §🧾 reserves NOT_RUN for
        # "examined nothing", and a budget eaten entirely by pre-work is exactly that. capture.py is the
        # live case: its traced stats pass alone outruns the budget, so this branch used to answer
        # UNKNOWN — the vocabulary of a run that mutated something — about a run that reached no mutant.
        _bstatus, _breason = budget_exhaustion_verdict(
            len(_refused_budget), _counts["decided"], time.monotonic() - _gate_t0
        )
        _breason = f"{_breason} — {_limit_note}"  # the verdict object names the limit also
        # ── THE DECLARED EXCLUSION (owner ruling 2026-10-03) ─────────────────────────────────────
        # The refusal above is correct and, for `capture.py`, permanent: mutmut generates the whole
        # module's population whatever the glob, so no narrowing of the diff reaches it. Where that
        # cost has been MEASURED and DECLARED, the honest status is NOT_APPLICABLE — the criterion
        # does not bind on a population the tool cannot generate scoped — rather than an UNKNOWN that
        # every future PR on that function rediscovers.
        #
        # 🔴 The exclusion is allowed exactly one transition and `declared_exclusion_status` enforces
        # it: UNKNOWN -> NOT_APPLICABLE, only while NOTHING is blocking, only when EVERY refused
        # function is declared. It cannot clear a survivor and it cannot produce PASS. `blocking` is
        # computed here from the same `cls` the verdict below reads, so the two cannot disagree.
        # `_refusal_rows`, NOT `_unmeasured`: that name is already bound at the top of this function
        # as `list[str]` for the globs whose COUNT could not be stood behind, and #3258 rebound it here
        # to `list[dict]`. mypy flagged both the assignment and the later argument.
        #
        # It was never a live bug — the string consumer at the `if _unmeasured:` block above RETURNS,
        # so this line can only run when that list is empty — but two unrelated things sharing one name
        # in a 1,000-line function is exactly the setup where a later reorder loses data silently. The
        # types said so before a reader would have.
        _refusal_rows = unmeasured_rows(_refused_budget, _declared, _now_utc())
        if _refusal_rows:
            verdict["unmeasured"] = _refusal_rows
            if a.json:
                Path(a.json).write_text(json.dumps(verdict, indent=2), encoding="utf-8")
            # Ingestion is OPT-IN and writes only the ledger — never a verdict, never a status line
            # (§🧾 PARTIAL-ADOPTION-DETECTION reds a second status printer). CI does not pass the
            # flag: a gate that rewrites a committed file mid-run dirties the tree it is judging.
            if a.record_unmeasured:
                try:
                    _doc = json.loads(UNMEASURED_PATH.read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    _doc = {}
                _merged = merge_unmeasured(_doc, _refusal_rows)
                UNMEASURED_PATH.write_text(json.dumps(_merged, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
                print(f"  ↳ recorded {len(_refusal_rows)} unmeasured row(s) → tools/{UNMEASURED_PATH.name}")
        _sub = declared_exclusion_status(
            _bstatus,
            refused=_refused_budget,
            declared=_declared,
            blocking=len(cls["unclassified"]) + len(cls["real_gap"]),
        )
        # This path emits before the ordinary survivor report, and the counter is measured here too —
        # `classify` has run, so the number exists and absence would be a lie about a run that looked.
        _blame["blocking"] = len(cls["unclassified"]) + len(cls["real_gap"])
        _bcode = 2
        if _sub:
            _bstatus, _breason = _sub
            _bcode = 0
            print(
                f"\n  ✓ every refused function is DECLARED in tools/{EXCLUSIONS_FILE} — the gate "
                "reports NOT_APPLICABLE, not UNKNOWN."
            )
            print(
                "    Nothing was excused: no survivor was blocking on this run, and a declaration "
                "cannot clear one.\n"
                "    This is dated debt. briefs/MUTATION-SCOPED-GENERATION-2026-09-28-BRIEF.md is "
                "what retires it."
            )
        _b = emit(_bstatus, _breason, _bcode)
        if not a.report_only:
            return _b
        _refusal = _b

    # ── WHAT THIS RUN PUT ASIDE, PRINTED BEFORE EITHER VERDICT ───────────────────────────────────
    # Above the pass AND above the survivor report, because the exclusion is the same size either
    # way and a reader of a PASS is the one who cannot otherwise know it happened. The gate's own
    # rule, written in three places in this file: a filter that does not publish what it removed is
    # the shape this gate exists to refuse.
    _nr = verdict.get("not_required") or []
    if _nr:
        print(
            f"\n  ⊘ {len(_nr)} mutant(s) NOT REQUIRED — the changed token lies inside a string literal, so "
            "this\n     run does not demand a test that observes it. They are NOT killed and NOT equivalent:"
        )
        for _e in _nr[:12]:
            _at = f"  {_e['file_line']}" if _e.get("file_line") else ""
            print(f"      ── {_e['mutant']}{_at}")
        if len(_nr) > 12:
            print(f"      … and {len(_nr) - 12} more (all of them in the --json record)")
        print(
            "     mutmut wraps EVERY literal in XX sentinels, so this exclusion covers a dict key, a\n"
            "     strftime pattern and a join separator as readily as a log message. If one of these\n"
            "     carries data a consumer reads, the test that reads it is owed."
        )
    # THE INHERITED SET IS REPORTED ON BOTH PATHS, because a reader of a green run needs it as much
    # as a reader of a red one: it is the difference between "this function is clean" and "this
    # function's holes belong to someone else's PR".
    for _ln in inherited_report(cls["inherited"], locate=survivor_location):
        print(_ln)
    blocking = cls["unclassified"] + cls["real_gap"]
    _blame["blocking"] = len(blocking)
    if not blocking:
        n_ex = len(cls["excused"])
        # THE PROSE MUST MATCH THE VERDICT. "every mutant was killed" over a population of ZERO is true
        # and useless — vacuously true of a run that mutated nothing — and it is what a reader sees
        # ABOVE the NOT_APPLICABLE the contract requires. Say which case this is.
        _ran_box[0] = _ran
        if _checked() == 0:
            print("\nmutate-diff: nothing was mutated — every changed line is outside mutation scope.")
        else:
            # THE HEADLINE CARRIES ITS EXCLUSIONS. "every mutant was killed" is FALSE while a mutant was
            # set aside without any test observing it — #3654 printed that line over 182 killed, 2
            # excused and 6 string-literal mutants nothing looked at, against decided 190. The headline
            # is the sentence a reader quotes, so it names what it was reached under.
            n_nr = _counts["notRequired"]
            # AND THE INHERITED SET RIDES IN THE HEADLINE TOO. "every mutant was killed" is false
            # while a survivor stands, however correctly this run declined to blame it — which is
            # the same sentence #3654 printed over six mutants nothing had observed.
            n_inh = _blame["inherited"]
            aside = ", ".join(
                p
                for p in (
                    f"{n_ex} recorded as equivalent" if n_ex else "",
                    f"{n_nr} not required" if n_nr else "",
                    f"{n_inh} inherited from main" if n_inh else "",
                )
                if p
            )
            print(
                "\nmutate-diff: every mutant on the changed functions"
                + (" a test is owed for" if n_nr else "")
                + (" that main's record does not already own" if n_inh else "")
                + " was killed"
                + (f" ({aside})." if aside else ".")
            )
        _ran_box[0] = _ran
        _counts["excused"] = n_ex
        if _refusal is not None:
            print("  (informational — the run's verdict is the UNKNOWN refusal above; not a PASS)")
            return _refusal
        return emit("PASS", None, 0)

    _inh_note = (
        f"  A further {_blame['inherited']} survivor(s) are inherited and are NOT counted here.\n"
        if _blame["inherited"]
        else ""
    )
    print(
        f"\nmutate-diff: {len(blocking)} mutant(s) survived in the {_scope['functions']} function(s) this "
        f"branch changed ({_scope['lines']} changed line(s)) — no test can see them.\n"
        "  The unit is the FUNCTION, not the line: a survivor here may sit on a line you did not touch.\n" + _inh_note
    )
    for _ln in survivor_report(cls["unclassified"], cls["real_gap"]):
        print(_ln)
    print(
        "\n  Each one means: change that line and the suite stays green. Either add an assertion that\n"
        "  observes it, or — if it is genuinely unkillable — record it in tools/mutate-equivalence.json\n"
        "  with a `probe` saying what you actually ran. Reproduce locally with:\n"
        "      cd capture-host && .venv/bin/python tools/mutate_diff.py --base origin/main"
    )
    _ran_box[0] = _ran
    _counts["excused"] = len(cls["excused"])
    if _refusal is not None:
        print("  (informational — the run's verdict is the UNKNOWN refusal above, which outranks survivors)")
        return _refusal
    return emit(
        "FAIL",
        f"{len(blocking)} mutant(s) survived in the {_scope['functions']} function(s) this branch "
        f"changed ({_scope['lines']} changed line(s)) — no test observes them",
        0 if a.report_only else 1,
    )


if __name__ == "__main__":
    raise SystemExit(main())
