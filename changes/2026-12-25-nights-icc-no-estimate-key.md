---
bump: patch
type: fixed
---

The result object of the cohort page `nights-icc-analysis` keeps the key of each arm. An arm with no estimate has `icc1: null`, its count of subjects and a reason in `iccReason`. This applies to `metrics` and to `latent`. Before, the key was absent, and a reader could not tell "no estimate" from "no such arm". The reason is `too-few-subjects` when fewer than two subjects have two occasions. The other numbers of such an arm are null.

The reason for an arm of equal values is now `no-spread`. The page reads the values to find such an arm. It tests if the largest value equals the smallest value. Before, the page tested the answer of the kernel for NaN. Three subjects with the values 0.1, 0.1 and 0.1 gave an ICC of 0.786 there, and that number came from rounding only.

The CSV of a cancelled run has the name `nights-icc-results-partial.csv`.
