---
bump: patch
type: fixed
brief: none
---

Eight analysis tools stop reporting a decision that they did not make (Shrike 884, 890, 896, 897, 898, 899, 902 and 904).

`tools/mutation-equiv-source.mjs` reads an operand beside `and` or `or` as a truthiness test only in a condition. A value that a chain returns can still leak, so the tool no longer clears that mutant as equivalent.

`tools/pat-floor-offset.mjs` excludes a pair whose night carries no positive RR or no beat offset. It also excludes a pair whose night has no seam scan, and it counts those nights in `seamUnmarked`.

`tools/pat-host-offset.mjs` flags an unknown reference mode or timing point in a result row.

`tools/mutation-ai-probe.mjs` reports the new kills apart from the kills that it read from earlier runs.

`tools/beat-leg-closure.mjs` puts the block and beat counts in the result of a refusal, and in its refusal line.

`tools/defect-bench.mjs` gives UNDERPOWERED and exit 1 for a set with no task, also while candidates wait for proof. Its oracle id now hashes `summaryCounts`.

`tools/cvhr-edge-widen.mjs` reads a negative added maximum as over-exclusion with SHORTFALL, not as a failure to neutralise.

`tools/pat-window-oracle.mjs` gives UNDEFINED when the null arm has no spread, not "null not beaten".
