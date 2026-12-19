<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Result: the breathing rates of ECGDex and PpgDex against two effort belts

- **Pre-statement:** `pre-statements/2026-12-19-breathing-rate-study.md`, stamped 2026-12-19 10:55:01 GMT (DigiCert) and 10:55:02 GMT (Sectigo).
- **The word of the owner:** given on 2026-12-19, before the read. The coordinator relayed it.
- **The read:** one run, from 2026-12-19 10:58 UTC to 15:10:09 UTC, at commit `1d6e86fe3`.
- **Code and scoring tool:** the three SHA-256 values are equal to the pre-statement.
- **Output of the tool:** SHA-256 `9e9fa5c67181baffc56acaf5acbe7aade046c71f7c49b7b24d5c2414d835699e`.

## The answer

**Status: FAIL. One of the two metrics met all its gates, and the other missed two.**

| metric | primary set | status | gates missed | the rule proposes |
|---|---|---|---|---|
| `edrResp` of ECGDex | `challenge` | PASS | none | `emerging` |
| `respRate` of PpgDex | `isleeps` | FAIL | B (bias) and W (share within 2) | `experimental` |

The tool gives one status for the two metrics together, so one miss makes it FAIL.

The pre-statement expected a failed gate for `edrResp`. That expectation was wrong on these sets.

## The records

| set | found | read | with a belt rate | with a belt rate and a metric |
|---|---|---|---|---|
| `challenge` | 994 | 994 | 956 (96.2 %) | 813 |
| `isleeps` | 90 | 90 | 81 (90.0 %) | 81 |

The tool refused no record. The files of both sets did not change during the run. The output counts
2977 files for `challenge`, because its list holds each `.mat` name in the folder. These are 994
signal files, 994 arousal files and 989 files of the test part. The tool opened the 994 signal files
only. No file of the two sets has a date after the stamp.

## The gates

The brackets hold the 95 % interval. The rates are in breaths per minute.

| figure | floor | `edrResp`, n = 813 | PpgDex `respRate`, n = 81 |
|---|---|---|---|
| A: answers | 80 % | 85.0 % (met) | 100 % (met) |
| B: bias | within 1 | +0.63 [0.49, 0.77] (met) | −1.19 [−1.85, −0.63] (missed) |
| W: share within 2 | 80 %, lower limit 70 % | 83.4 % [80.9, 85.9] (met) | 79.0 % [69.1, 87.7] (missed) |
| C: gain over the best constant | lower limit above 0 | 0.91 [0.75, 1.07] (met) | 0.69 [0.006, 1.32] (met) |
| R: rank correlation | 0.6, lower limit 0.4 | 0.78 [0.74, 0.82] (met) | 0.70 [0.50, 0.86] (met) |
| mean absolute difference | no gate | 1.28 [1.17, 1.41] | 1.72 [1.22, 2.34] |
| the same for the best constant | no gate | 2.19 | 2.41 |
| share within 3 | no gate | 90.3 % | 84.0 % |
| 95 % limits of agreement | no gate | −3.40 to +4.66 | −6.59 to +4.21 |

PpgDex met gate C by a small distance: the lower limit is 0.006 per minute.

## Figures without a gate

| figure | `edrResp` on `isleeps` | ECGDex `respRate` on `challenge` | ECGDex `respRate` on `isleeps` |
|---|---|---|---|
| records | 75 of 81 | 956 of 956 | 81 of 81 |
| bias | −0.01 [−0.48, 0.36] | −0.47 [−0.60, −0.34] | −0.97 [−1.53, −0.53] |
| mean absolute difference | 0.91 [0.60, 1.34] | 1.00 [0.89, 1.12] | 1.17 [0.76, 1.69] |
| share within 2 | 94.7 % [89.3, 98.7] | 87.6 % [85.5, 89.6] | 86.4 % [79.0, 93.8] |
| rank correlation | 0.87 [0.71, 0.96] | 0.80 [0.76, 0.84] | 0.79 [0.60, 0.94] |
| gain over the best constant | 1.33 [0.98, 1.71] | 1.25 [1.12, 1.39] | 1.23 [0.78, 1.68] |
| 95 % limits of agreement | −3.81 to +3.78 | −4.39 to +3.46 | −5.43 to +3.49 |

The next table shows the differences in single windows of 300 s. Each value is the median over records.

| window rate | set | records | windows | absolute difference | bias | share that differs by more than 3 |
|---|---|---|---|---|---|---|
| ECGDex | `challenge` | 955 | 51 267 | 0.87 | −0.17 | 7.0 % |
| ECGDex | `isleeps` | 81 | 4331 | 0.95 | −0.49 | 8.6 % |
| PpgDex | `isleeps` | 81 | 4319 | 0.76 | −0.30 | 5.7 % |

The ECGDex window rate is the partner of `rraccRate` on the card "RRacc–EDR agreement". In the
median record of these sets, that partner is within 1 per minute of the belts.

## What the reference refused

| | `challenge` | `isleeps` |
|---|---|---|
| windows of 300 s | 91 475 | 8536 |
| windows with a belt rate | 51 783 (56.6 %) | 4391 (51.4 %) |
| minutes: `no-dominant-breath` | 145 136 | 18 111 |
| minutes: `half-rate-power` | 25 398 | 371 |
| minutes: `peak-at-band-edge` | 21 016 | 837 |
| minutes: `belts-disagree` | 13 329 | 951 |
| minutes: `flat-belt` | 671 | 1022 |

Almost half of the windows have no belt rate. The figures above speak about steady breathing.

## What the result means

- `edrResp` has the grade `experimental` today. The grade rule proposes `emerging`.
- `edrResp` gave no rate on 143 of the 956 records with a belt rate.
- An earlier study on 23 private nights of one person found that a constant was better than `edrResp`.
  Those nights differ little from each other. This study compares people, and people differ more. The
  two results do not conflict, and the gain here does not show a gain between the nights of one person.
- The PpgDex `respRate` reads too low on average. Its grade is `experimental` today, and the grade rule proposes the same.
- This study says nothing about the correctness of `rraccRate`.

## Limits

- The ECG and the pulse wave are from clinic devices, not from ours.
- `isleeps` has 81 scored records, and its patients had a stroke.
- The limits of the pre-statement apply without a change.

This result changes no code and no grade. A grade change is a different pull request.
