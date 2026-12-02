---
bump: patch
type: fixed
brief: none
---

Three tools now emit a valid verdict on every arm (Tern batch 35, V9: F1, F5, F8, F9).

- `module-carriers.mjs` F1: the NOT_RUN arm carries a null result, and a null commit carries a `commitReason`. Before, both threw, so the tool emitted no object.
- `no-network-surface-parity.mjs` F5: a key with no reason excludes a page that the tool examined and found bad. That page now counts in `checked`, not in `excluded`. The FAIL now states the pages that cause it.
- `null-fuzz.mjs` F8: the NOT_RUN arm carries a null result, so `--iters 0` emits its object and no longer exits 2.
- `null-fuzz.mjs` F9: the population counts fuzzed iterations, and the criterion now counts them too (`fuzzed_iterations_with_a_failing_assertion`, unit `iterations`). `result.failing_iterations` holds the count. A P1 failure still fails the run. A bundle written before the count existed reads null when it has failures, never 0.

Each fix has `--selftest` legs. A hand plant of each revert turns its leg red by name.
