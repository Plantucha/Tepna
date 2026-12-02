---
bump: patch
type: fixed
brief: none
---

<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->
# Five verdicts now count the set their own criterion judges

Tern batch 26 unit V4 — rows F1, F2, F3, F8 and F9. Each of the five tools emitted one
`tepna.verdict/1` object whose `population` named a set the criterion does not range over. A reader
who trusts the population read a decision over the wrong denominator. Each fix is one predicate or
one field, and each carries a probe that reds when main's predicate goes back in.

- **F1 · `tools/defect-bench-solve.mjs`** — a task that violated a control wears
  `outcome: 'excluded'`, because the solver never scored it. The population read that word, so a
  run where every task violated a control published `FAIL` over `checked: 0`. The criterion counts
  exactly those violations, so the run examined that task. Three tasks now read `{3, 3, 0}`.
- **F2 · `tools/detector-change-advisory.mjs`** — an unresolved declaration is half of `bad`, so it
  reds the status. It sat in `excluded`, which made the `FAIL` name a cause the object said it never
  examined. The population counts both halves now.
- **F3 · `tools/docs-constants.mjs`** — `git rev-parse` inherited the caller's cwd, so a run from
  outside this checkout read another repository, or threw. It reads the repository root now. The
  catch arm also emitted a bare null commit, which `verdict.js` refuses, so the run that could name
  no commit emitted no object at all. It names a `commitReason`.
- **F8 · `tools/flag-exit-scan.mjs`** — the population published the size of `tools/`: 383 files.
  The census judges the tools that wear the shape (45) and the ratchet judges the ones claiming
  health (41). The scan size moves to `result.examined`, where a reader still sees it.
- **F9 · `tools/fold-generation.mjs`** — the criterion counts nights and the population counted
  exports. A corpus holds several exports per night, so the published denominator was too large.
  The export totals stay in `result.exports`.

`docs-constants.mjs` composes the fleet's one code-identity resolver, `producedByOf` from
`tools/corpus-scope-core.mjs`, rather than a second `git rev-parse` of its own. That resolver reads
the git directory of its own root, so no cwd reaches it, and it names a reason when it reads no sha.
The `fold-generation` selftest pinned the old export count, so this unit updates that leg to the
nights the criterion counts, and the leg states both numbers.

No bundle, no DSP and no ledger moves. The five tools are gates and analysis tools only.
