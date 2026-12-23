<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Result: the median of the epoch rates of PpgDex against two effort belts, round 2

- **Pre-statement:** `pre-statements/2026-12-22-ppgdex-resp-rate-round-2.md`, stamped 2026-12-22 23:14:41 GMT (DigiCert) and 23:14:42 GMT (Sectigo).
- **The review:** the coordinator accepted the draft with no change on 2026-12-22, before the stamp.
- **The read:** one run, from 2026-12-22 23:29:24 UTC to 2026-12-23 00:44:54 UTC, at commit `7d38c060e`. It was one process with a peak of 1.0 GB.
- **Code:** `ppgdex-dsp.js` and the tool of round 1 have the SHA-256 values of the pre-statement. The tool of round 2 is `tools/breathing-rate-round2.mjs`, SHA-256 `deedbb5cbdfe90a608340b3ccee87db93cda955a1a7eea75697769b7026cd817`. The author posted this hash before the run.
- **Output of the tool:** SHA-256 `7d71badd86444685b07602bfcabd993d888960367171c265209a91a1325c50b9`.

## The answer

**Status: PASS. The median of the epoch rates met all six lines on `isleeps`.**

The set is not new. The idea came after the result of round 1 on the same 81 records. This pass thus supports a code change. It supports no grade above the grade that round 1 proposed.

## The records

| figure | count |
|---|---|
| `.edf` files, with the digest of the pre-statement | 97 |
| records with two belts, found and read | 90 |
| records that the tool refused | 0 |
| records with a belt rate | 81 (90.0 %) |
| records with a belt rate and the new rate | 81 |
| records with a belt rate and the shipped rate | 81 |
| records with no new rate, reason `under-12-epochs-with-a-rate` | 1 |

The record with no new rate has no belt rate. The files did not change during the run. No `.edf` file has a date after the stamp.

## The lines

The brackets hold the 95 % interval from 2,000 bootstrap draws of records. The rates are in breaths per minute. The two columns have n = 81.

| line | floor | `respRateEpochMedian` | the shipped `respRate`, no line |
|---|---|---|---|
| A: answers | 80 % | 100 % (met) | 100 % |
| B: bias | within 1 | −0.45 [−0.85, −0.13] (met) | −1.19 [−1.85, −0.63] |
| W: share within 2 | 80 %, lower limit 70 % | 91.4 % [84.0, 96.3] (met) | 79.0 % [69.1, 87.7] |
| C: gain over the best constant | lower limit above 0 | 1.62 [1.23, 2.03] (met) | 0.69 [0.006, 1.32] |
| R: rank correlation | 0.6, lower limit 0.4 | 0.87 [0.74, 0.97] (met) | 0.70 [0.50, 0.86] |
| D: mean of d | lower limit above 0 | 0.94 [0.51, 1.44] (met) | not applicable |

Line D used 81 records. No record lacked the shipped rate, and no record lacked the new rate.

On its five lines the shipped rate has the status FAIL, with B and W missed. Its figures are equal to the figures of round 1, on the code of this run.

## Figures without a line

| figure | `respRateEpochMedian` | the shipped `respRate` |
|---|---|---|
| mean absolute difference | 0.78 [0.50, 1.17] | 1.72 [1.22, 2.34] |
| the same for the best constant | 2.41 | 2.41 |
| share within 3 | 95.1 % | 84.0 % |
| 95 % limits of agreement | −3.69 to +2.80 | −6.59 to +4.21 |

- Epochs with a rate for each record, over the 90 records: least 0, median 95, largest 118.
- Records with the new rate at an end of the band: 0 of 89. The tool counts a rate within 0.12 per minute of 9 or of 24.

## The expectation of the author

The pre-statement expected that lines B and D are met. It was not sure of line W. Lines B and D are met. Line W is met, and the lower limit of its interval is 84.0 %.

## Limits

- The set is not new, as the answer says. A new set is necessary before a grade above the proposal of round 1.
- The bias stays negative. Its interval is −0.85 to −0.13 and does not hold 0.
- The estimator cannot give a rate below 9 or above 24 per minute.
- The limits of round 1 apply. The pulse wave is from a finger clip of a clinic, and the patients had a stroke. The reference is steady breathing only, with one rate for a night.
- One deviation in the tool has no effect on a figure. The pre-statement names "the tool of round 1 with one new field". The tool of round 2 is a new file that imports the tool of round 1. The reference and the statistics are thus the same code. The hash of the tool of round 1 did not change.
- Before the run, `--smoke 1` read one record and printed time and counts only.

## What this result proposes

This study changed no code and no grade. It proposes that `freq.respRate` of PpgDex becomes the median of the epoch rates. That change needs a different pull request. The owner or the coordinator decides.
