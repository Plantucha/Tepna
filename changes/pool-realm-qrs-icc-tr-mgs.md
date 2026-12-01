---
bump: patch
type: changed
brief: none
---

Three mutation-kill groups on the vm-realm harness, for `qrs-yield-analysis.js`, `nights-icc-analysis.js` and `treatment-response-analysis.js`. They pin 25 survivors from Shrike's `MUT-2026-12-01` pool sweep: QY1-8, NI1-5 and 7-9, TR1-9.

A hand plant of each mutant turns its group red. Tests only: `tests/dex-tests.js`, no source change.

`qrs-yield-analysis.js` is not in the delegation registry. It names no kernel call, because it keeps a private `median`. One leg runs that median beside `AnalysisStats.median` on six inputs, and goes red when they part.
