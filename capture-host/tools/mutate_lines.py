#!/usr/bin/env python3
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""Mutate the CHANGED LINES of a module that the diff gate does not measure.

    python tools/mutate_lines.py --base origin/main [--json out.json]

WHY. `mutate-exclusions.json` declares `capture.py` and `webmon.py`, because the diff gate judges whole
functions and those functions are too large for its budget. So a change there merged with no mutant run at
all. The lines that a commit changes are few: over the last 60 commits of the two files (30 each, read
2026-12-20) the median was 20 mutants and the largest was 273.

WHAT IT DOES NOT SAY. A line run is weaker than a function run. A change can make a mutant on an OLD line
of the same function live, and this tool never looks there. So the declaration stays, the diff gate still
answers NOT_APPLICABLE for these modules, and this tool is ADVISORY: a survivor here exits 0 and blocks
nothing. Only a run that could not look exits 2.

It reads the same selection, the same runner and the same string-literal rule as the gate, so a survivor
here is one that the gate would name."""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(HERE), str(HERE / "tools")]
import mmeta  # noqa: E402
import mutate as mut  # noqa: E402
import mutate_diff as gate  # noqa: E402
import verdict as V  # noqa: E402
from mutation_diff import (  # noqa: E402
    EMPTY_DIFF,
    STRING_ONLY,
    SURVIVED,
    UNDECIDED,
    clean_run_refusal,
    declared_module,
    diff_key,
    functions_covering,
    mutant_file_line,
    split_results,
    string_only_verdict,
)

TOOL = "capture-host/tools/mutate_lines.py"
CRITERION = {"name": "survivors_on_changed_lines", "threshold": 0, "unit": "mutants", "direction": "lte"}


def unread_reason(r: dict) -> str | None:
    """Why this run answered nothing, or None. Each of these fields means the mutants were not all judged."""
    for key in ("error", "refused_memory", "generation_timed_out", "results_timed_out", "timed_out"):
        if r.get(key):
            return f"{key}: {str(r[key])[:200]}"
    return None


def measure(module: str, lines: set[int], budget: float) -> dict:
    """One module: the mutants on these lines, judged. `unread` is a reason, and then no count is one."""
    out: dict = {"module": module, "lines": len(lines), "unread": None, "generated": 0, "decided": 0}
    out.update(survivors=[], notRequired=0, undecided=[])
    source = gate._read_source(HERE / module)
    stems = functions_covering(source, lines)
    if stems is None:
        return {**out, "unread": f"{module} does not parse, so its changed functions are not known"}
    out["functions"] = sorted(stems)
    if not stems:
        return out
    t0 = time.monotonic()
    tests = mut.tests_for(module)
    clean = mut.clean_run_seconds(tests) if tests else (0.0, False)
    if not clean[1]:
        return {**out, "unread": clean_run_refusal(module, clean[0], 1)}
    left = int(budget - (time.monotonic() - t0))
    if left <= 0:
        return {**out, "unread": f"the clean run took {clean[0]:.0f}s, and the budget is {budget:.0f}s"}
    globs = tuple(f"{module[:-3]}.{s}__mutmut_*" for s in sorted(stems))
    r = mut.run_one(module, only=globs, clean=clean, timeout=left, scope=frozenset(stems), lines=frozenset(lines))
    out["seconds"] = round(time.monotonic() - t0)
    why = unread_reason(r)
    if why:
        return {**out, "unread": why}
    work = Path(r["work"])
    gen = [mmeta.generated_count(work, module, g) for g in globs]
    if any(n is None for n in gen):
        return {**out, "unread": "the mutants file could not be read back, so no count was taken"}
    out["generated"] = sum(gen)
    out["decided"] = sum(mmeta.decision_count(work, module, g) for g in globs)
    split = split_results(r.get("results") or "")
    out["undecided"] = [n for n, _ in split[UNDECIDED]]
    for name in split[SURVIVED]:
        show = subprocess.run(
            [str(gate.VENV_PY), "-m", "mutmut", "show", name], cwd=work, capture_output=True, text=True
        ).stdout
        if string_only_verdict(show)[0] in (STRING_ONLY, EMPTY_DIFF):
            out["notRequired"] += 1
            continue
        out["survivors"].append(
            {"mutant": name, "key": diff_key(show), "file_line": mutant_file_line(show, source, name)}
        )
    return out


def judge(rows: list[dict]) -> dict:
    """The verdict fields over every module. A module that could not be read is never a zero."""
    unread = [f"{r['module']}: {r['unread']}" for r in rows if r["unread"]]
    eligible, checked = sum(r["generated"] for r in rows), sum(r["decided"] for r in rows)
    left = [s for r in rows for s in r["survivors"]]
    open_ = eligible - checked
    if unread:
        status, reason = "UNKNOWN", "; ".join(unread)
    elif not rows:
        status, reason = "NOT_APPLICABLE", "0 declared modules changed, so the diff gate measures this diff itself"
    elif not eligible:
        status, reason = "NOT_APPLICABLE", "the changed lines hold 0 mutants"
    elif left:
        status, reason = "SHORTFALL", f"{len(left)} of {eligible} mutant(s) on the changed lines survive"
    elif open_:
        status, reason = "UNKNOWN", f"{open_} of {eligible} mutant(s) ended with no decision"
    else:
        status, reason = "PASS", None
    nothing = status == "NOT_APPLICABLE" or (status == "UNKNOWN" and not checked)
    return {
        "status": status,
        "population": {"checked": checked, "eligible": eligible, "excluded": open_},
        "result": None if nothing else {"survivors": len(left), "notRequired": sum(r["notRequired"] for r in rows)},
        "reason": reason,
    }


def verdict_object(rows: list[dict], commit: str, at: str) -> dict:
    return V.make(
        gate="mutate-lines",
        criterion=CRITERION,
        evidence=[TOOL, "capture-host/tools/mutate-exclusions.json"],
        tool=TOOL,
        commit=commit,
        at=at,
        **judge(rows),
    )


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    ap.add_argument("--base", default="origin/main")
    ap.add_argument("--budget", type=float, default=3600.0, help="seconds for all modules, clean runs included")
    ap.add_argument("--json", default=None, help="write the rows and the verdict here")
    ap.add_argument("--verdict-sample", action="store_true", help="print one canned verdict alone, with no run")
    a = ap.parse_args(argv)
    if a.verdict_sample:
        print(json.dumps(verdict_object([], commit="0" * 12, at="2026-12-20T00:00:00Z")))
        return 0
    declared = gate.load_exclusions()
    changed = {m: ln for m, ln in gate.changed_lines(a.base).items() if declared_module(declared, m)}
    end = time.monotonic() + a.budget
    rows = []
    for module, lines in sorted(changed.items()):
        print(f"  {module}: {len(lines)} changed line(s)", flush=True)
        row = measure(module, lines, end - time.monotonic())
        rows.append(row)
        if row["unread"]:
            print(f"    ⊘ {row['unread']}", flush=True)
            continue
        print(
            f"    {row['generated']} mutant(s), {row['decided']} decided, {row['notRequired']} in message text",
            flush=True,
        )
        for s in row["survivors"]:
            at = f"{module}:{s['file_line']}" if s["file_line"] else module
            print(f"    ✗ {at}  {s['key']}", flush=True)
    obj = verdict_object(rows, commit=gate._head_sha(), at=gate._now_utc())
    if a.json:
        Path(a.json).write_text(json.dumps({"modules": rows, "verdict": obj}, indent=1) + "\n", encoding="utf-8")
    print("VERDICT (tepna.verdict/1): " + json.dumps(obj))
    return 2 if obj["status"] == "UNKNOWN" else 0


if __name__ == "__main__":
    sys.exit(main())
