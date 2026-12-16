# tepna-capture — mutation_pure.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The DECISION LOGIC behind `tools/mutate_pure.py`, split out so it sits inside the coverage floor.

Fourth of the family (after `mutation_triage`, `mutation_diff`, `mutation_sweep`) and the same house
rule: `tools/` is outside the coverage denominator until something imports it, which is fine for
`glob`/`subprocess`/`argparse`/IO and NOT fine for logic that can return a WRONG ANSWER instead of
failing loudly.

WHAT IS AT STAKE HERE. `harvest` decides WHICH mutants get tested at all, by a line scan over a
generated file that is far too large to `ast.parse` (capture.py's is 1.9 M lines). Both directions of
a mistake are silent and both corrupt the measurement:

  · UNDER-harvest — a mutant whose body is cut short, or whose `def` the regex misses, is simply
    absent. It is never tested and never counted, so the run reports a smaller total and a higher
    kill rate. Nothing says a mutant went missing.
  · OVER-harvest — admitting `__mutmut_orig` tests the ORIGINAL function as though it were a mutant.
    It passes every test by construction, so it is reported as SURVIVED: a fabricated test gap that
    sends someone hunting for an assertion that already exists.

`tools/mutate_pure.py`'s own header names the neighbouring hazard in the same terms — a load-time
alias makes the swap invisible so "every mutant would look survived", which it calls "a silent false
negative, the worst outcome a measurement tool can have". That is exactly right, and it is the reason
this scan belongs inside the floor rather than beside the guard that watches for it.

`plan_cases` decides WHICH TESTS run against those mutants, and `first_failing` decides what counts as
a KILL. Both are the same class of hazard as the scan, in the other direction:

  · A test wrongly admitted runs without the autouse fixtures its conftest would have applied, so it
    can fail for a reason that has nothing to do with the mutant — a fabricated kill. The baseline
    guard in `tools/mutate_pure.py` catches the clean-run case of this and nothing catches the rest.
  · A test wrongly skipped contributes no verdict, so a mutant it would have killed is reported as
    SURVIVED. That is the 11 % kill understatement this tool measured against mutmut before the
    fixture question was settled. EVERY skip is therefore RETURNED with its reason, never dropped.
  · `first_failing` holds the kill decision in seven lines: ANY raise is a kill, `BaseException`
    included, because a mutant that trips `SystemExit` or a recursion limit is detected, not excused.
    Narrowing it to `Exception` would silently reclassify those as survivors.

⚠️ THE `__mutmut_orig` EXCLUSION IS RETURNED, NOT DROPPED. It used to happen inside a condition with
nothing said. An exclusion a caller cannot see is one nobody can audit — the same reason
`mutation_sweep.select_tests` reports the test files it drops.
"""

from __future__ import annotations

import inspect
import re
from collections.abc import Callable, Collection, Iterable
from typing import Any

__all__ = ["DEF", "first_failing", "harvest_text", "plan_cases"]

# mutmut names every generated copy `x_<func>__mutmut_<n>`, plus one `__mutmut_orig`. The regex
# captures the indent (so the body's end can be found by dedent) and the name.
DEF = re.compile(r"^(\s*)(?:async\s+)?def\s+(x[\w]*__mutmut_(?:\d+|orig))\s*\(")


def harvest_text(text: str, funcs: list[str]) -> tuple[dict[str, list[tuple[str, str]]], list[str]]:
    """`(harvested, skipped_originals)` from the generated mutants file's TEXT. PURE.

    Takes text rather than a path: the read is plumbing and belongs to the caller, the scan is the
    decision. Returns the `__mutmut_orig` names it skipped so the caller can report them — testing the
    original as a mutant would produce a mutant that survives by construction.

    A body ends at the first non-blank line indented no further than the `def`. Blank lines do NOT end
    it (a blank line has no indentation and would truncate every multi-paragraph function)."""
    want = {f"x_{f}__mutmut_" for f in funcs}
    out: dict[str, list[tuple[str, str]]] = {f: [] for f in funcs}
    skipped: list[str] = []
    lines = text.splitlines(keepends=True)
    cur = start = None
    indent = 0

    def close(end: int) -> None:
        if cur is None:
            return
        for f in funcs:
            if cur.startswith(f"x_{f}__mutmut_"):
                if cur.endswith("__mutmut_orig"):
                    skipped.append(cur)
                else:
                    out[f].append((cur, "".join(lines[start:end])))

    for n, line in enumerate(lines):
        m = DEF.match(line)
        if m:
            close(n)
            name, indent = m.group(2), len(m.group(1))
            cur = name if any(name.startswith(w) for w in want) else None
            start = n
        elif cur is not None and line.strip() and not line.startswith(" " * (indent + 1)):
            close(n)
            cur = None
    close(len(lines))
    return out, skipped


# A PLAN, NOT A CALLABLE. The decision is which test becomes a case, under what id, bound to which
# parametrized values — all of it inspectable. Building the callable needs `MonkeyPatch` and a temp
# dir, which is plumbing and stays in `tools/mutate_pure.py`. Returning plans keeps the decision
# assertable without pytest in the loop.
def plan_cases(
    mod_name: str,
    members: Iterable[tuple[str, Any]],
    synth: Collection[str] = (),
) -> tuple[list[tuple[str, Any, dict[str, Any]]], list[str]]:
    """`(plans, skipped)` for one imported test module. PURE.

    `members` is that module's `vars(...).items()`; `synth` names the fixtures the caller can
    synthesise (empty today — see `tools/mutate_pure.py` on why synthesising was tried and reverted).
    A plan is `(case_id, fn, kwargs)`; a skip is a string naming the test AND the reason.

    🔴 EVERY REJECTION IS REPORTED. A test dropped quietly does not fail — it removes a verdict, and
    the mutant it would have killed then reads SURVIVED."""
    plans: list[tuple[str, Any, dict[str, Any]]] = []
    skipped: list[str] = []
    for nm, fn in members:
        if not nm.startswith("test_") or not callable(fn):
            continue
        marks = [m for m in getattr(fn, "pytestmark", []) if m.name == "parametrize"]
        params = list(inspect.signature(fn).parameters)
        if not marks:
            unmet = [p for p in params if p not in synth]
            if unmet:
                skipped.append(f"{mod_name}::{nm} (needs {', '.join(unmet)})")
            else:
                plans.append((f"{mod_name}::{nm}", fn, {}))
            continue
        # STACKED `parametrize` IS REFUSED, NOT GUESSED. Two marks are a cartesian product whose order
        # pytest owns; reproducing it here by hand would invent ids that name the wrong values.
        if len(marks) != 1:
            skipped.append(f"{mod_name}::{nm} (stacked parametrize)")
            continue
        # pytest accepts argnames EITHER as one comma-separated string OR as a sequence of names.
        # Reading only the string form raised `AttributeError: 'tuple' object has no attribute
        # 'split'` on the first `parametrize(("a", "b"), ...)` in the corpus, which killed the whole
        # run rather than one case — loud, but it meant the tool could not be pointed at those files.
        argnames = marks[0].args[0]
        names = [str(a).strip() for a in (argnames.split(",") if isinstance(argnames, str) else argnames)]
        others = [p for p in params if p not in names and p not in synth]
        if others:
            skipped.append(f"{mod_name}::{nm} (needs {', '.join(others)})")
            continue
        for vals in marks[0].args[1]:
            row = vals if isinstance(vals, (tuple, list)) else (vals,)
            plans.append((f"{mod_name}::{nm}[{row}]", fn, dict(zip(names, row))))
    return plans, skipped


def first_failing(cases: Iterable[tuple[str, Callable[[], Any]]]) -> str | None:
    """The first case id that RAISES, or `None` when every case passed. The KILL DECISION.

    `BaseException`, deliberately: a mutant that trips `SystemExit`, `KeyboardInterrupt` or the
    recursion limit has been DETECTED by that test. Catching `Exception` instead would let those
    escape the loop and never be recorded as kills at all."""
    for cid, fn in cases:
        try:
            fn()
        except BaseException:  # noqa: BLE001 — any raise is a kill, including SystemExit
            return cid
    return None


def tally(verdicts: "dict[str, str]") -> "dict[str, int]":
    """`killed`, `survived` and `skipped`, each counted from its own verdict.

    The report used to derive `survived = total - killed`, so a mutant that did not compile
    (`skipped`) counted as a survivor: a test gap reported for a mutant that never ran."""
    return {k: sum(v == k for v in verdicts.values()) for k in ("killed", "survived", "skipped")}


def measure_refusal(mutants: int, uncovered: "list[str]") -> "str | None":
    """The reason this run cannot report a measurement, or None when it can.

    Zero harvested mutants used to print a zero-mutant report and exit 0. A function that no case
    reaches is the load-time-alias hazard in this file's header: the probe saw no call, so every
    mutant of it would read SURVIVED although the swap may be the thing nobody saw. Both refuse."""
    if uncovered:
        return f"no case reaches {', '.join(uncovered)} — a load-time alias hides the swap, refusing"
    if mutants == 0:
        return "harvested 0 mutants for the named functions — nothing measured, refusing"
    return None


def self_check_exit(compared: int, disagreements: int) -> int:
    """`--self-check`'s exit code: 1 on a disagreement, 2 when it compared nothing, else 0.

    A reference file that names no verdict of this run left `compared: 0`, `ok: true` and exit 0, a
    pass over a comparison that did not happen."""
    if disagreements:
        return 1
    return 2 if compared == 0 else 0
