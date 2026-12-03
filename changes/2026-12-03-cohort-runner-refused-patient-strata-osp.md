---
bump: patch
type: fixed
brief: none
---

The cohort runner names a refused patient and a stratum it could not fit. Tern batch 98 rows F1, F2 and F3.

**F1.** `failureLedger.count` filtered the fatal records out, then counted the flagged ones. Ten refused patients printed `flagged 0` beside a card that listed ten entries. The summary download carried the same zero.

The ledger now counts the flagged patients and the refused ones together. It publishes each population separately as `flagged` and `fatal`, and `fatalSample` names each refused seed with its reason. The health table prints `patients scored X of Y` and a refused row. The progress stat subtracts the refused seeds, so a refusal no longer reads as done.

A refused seed is still never retried. The same seed throws again, because the generator is deterministic. The stat names the refusal instead.

**F2.** `tools/cohort-runner-headless.mjs` gated on `RESULTS.length`, which counts records. A refused patient has a record, so an all-fatal cohort reached N, wrote the arm and exited 0. The file itself read `counts.patients: 0`.

The gate now reads `aggregate().counts.patients` and `counts.fatal` before the write. It refuses any cohort that scored fewer than N patients, or refused one. The final line prints both numbers.

**F3.** A stratum under the 3-point fit floor left no key in `calibration.bySeverity`. A reader could not tell two severe nights from no severe patient at all.

Every stratum now keeps a key with its point count. A stratum with no fit carries `fit: null`, the floor, and a reason: `no-points`, `under-fit-floor` or `degenerate-stratum`. `strataSkipped` lists them beside the fits, and the health table prints a strata row.

A fitted stratum keeps the flat ols fields. `tools/robustness-rerun-ab.mjs` reads `slope`, `bias`, `r2` and `n` off each stratum directly, so a nested fit would have nulled every reported A/B value.

45 new assertions pin all three rows. They execute the shipped `aggregate()` in a realm built from the page source. 28 of them red against the code before this change.

Source: Tern batch 98 rows F1, F2, F3 (board #11803); the Shrike report ABS-cohort-runner-harness section 10.
