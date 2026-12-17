---
bump: patch
type: fixed
brief: none
---

Four analysis tools stop reporting a decision that they did not make (Shrike 907, 912, 915 and 919).

`tools/null-fuzz.mjs` gives UNDERPOWERED, not PASS, when a P1 leg threw on a run that is otherwise clean. Its reason names the throw.

`tools/mutation-suite.mjs` keeps a QUARANTINED mutant out of the survivor lists of `cluster` and `inventory`. Its line reads QUARANTINED, not SURVIVED.

`tools/judge-targets.mjs` and `tools/flag-exit-drive.mjs` print a NOT_RUN object for `--verdict-sample` and run nothing. The drive sample ran all eleven recipes and exited 0 over a FAIL.
