<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Result: the AF screen of ECGDex against annotated rhythm

- **Pre-statement:** `pre-statements/2026-12-17-af-screen-rhythm-study.md`, stamped 2026-12-18 01:48 GMT.
- **The read:** one run, 2026-12-17 20:49 to 21:05 EST, at commit `57fb6b60b`. It started after the
  stamps and after the push of the pre-statement.
- **Command:** `node tools/af-screen-rhythm-study.mjs --afdb DIR --mitdb DIR --nsrdb DIR --json`.
- **SHA-256 of the JSON output:** `df38455839883c2512dd175e9d007c8a0a8076e30efb404205ec2a5b4b307a28`.
- **Deviations from the pre-statement:** none.

## The answer

**Status: FAIL. The shipped path misses gates G1, G3a and G3b. `afScreen` stays `experimental`.**

The shipped path flags 27.9 % of the fibrillation windows of `afdb`. It gives the verdict `no-af` to
5 of the 17 records that have a fibrillation share of 30 % or more. A clear result of the screen
does not exclude atrial fibrillation.

## Populations

- Records found: `afdb` 25, `mitdb` 48, `nsrdb` 18. These are the counts of the publishers.
- Arm P scored 89 of 89 records with a signal. Arm R1 scored 91 of 91 records. No refusal.
- The check of the window cut passed on each record of each arm.

## The gates (arm P)

| gate | quantity | measured | needs | outcome |
|---|---|---|---|---|
| G1 | window sensitivity on `afdb` | 27.9 %, lower limit 17.0 % | 85 % and 80 % | missed |
| G2a | window specificity on `nsrdb` | 98.8 %, lower limit 97.0 % | 97 % and 95 % | met |
| G2b | window specificity on non-AF windows of `afdb` | 99.3 %, lower limit 98.6 % | 90 % and 85 % | met |
| G3a | class Z records that read `possible-af` | 8.6 % (5 of 58) | 5 % or less | missed |
| G3b | class H records that read `possible-af` | 41.2 % (7 of 17) | 80 % or more | missed |

## Window level

Each rate pools the windows of all records. The interval is the 95 % record bootstrap.

| arm | set | sensitivity on AF windows | specificity on non-AF windows |
|---|---|---|---|
| P | `afdb` | 27.9 % (3965 of 14191; 22 records; 17.0 to 37.1) | 99.3 % (18339 of 18473; 21 records; 98.6 to 99.7) |
| P | `mitdb` | 49.1 % (143 of 291; 8 records; 25.7 to 65.0) | 92.4 % (2675 of 2894; 45 records; 87.4 to 96.8) |
| P | `nsrdb` | no AF window | 98.8 % (53313 of 53937; 18 records; 97.0 to 99.8) |
| R1 | `afdb` | 81.2 % (12988 of 16003; 25 records; 64.3 to 93.2) | 96.4 % (20481 of 21253; 23 records; 94.7 to 98.0) |
| R1 | `mitdb` | 90.5 % (258 of 285; 8 records; 80.5 to 100.0) | 85.3 % (2522 of 2955; 45 records; 77.3 to 92.7) |
| R1 | `nsrdb` | no AF window | 98.8 % (53368 of 54042; 18 records; 96.8 to 99.8) |
| R2 | `mitdb` | 87.7 % (250 of 285; 8 records; 78.5 to 95.8) | 96.0 % (2838 of 2955; 45 records; 92.3 to 98.8) |
| R2 | `nsrdb` | no AF window | 98.8 % (53368 of 54042; 18 records; 96.8 to 99.8) |

Over the records with 10 or more scored windows of the class:

| arm | set | sensitivity: median [minimum to maximum], records | specificity: median [minimum to maximum], records |
|---|---|---|---|
| P | `afdb` | 21.8 % [0.0 to 54.3], 20 | 99.8 % [94.3 to 100.0], 21 |
| P | `mitdb` | 59.2 % [1.9 to 66.1], 6 | 100.0 % [45.6 to 100.0], 44 |
| P | `nsrdb` | none | 100.0 % [87.4 to 100.0], 18 |
| R1 | `afdb` | 89.0 % [21.1 to 100.0], 23 | 98.9 % [63.3 to 100.0], 23 |
| R1 | `mitdb` | 93.6 % [77.0 to 100.0], 6 | 99.4 % [13.3 to 100.0], 44 |

Area under the curve, AF windows against non-AF windows:

| arm | set | interval CV | interval-change entropy |
|---|---|---|---|
| P | `afdb` | 0.939 | 0.972 |
| P | `mitdb` | 0.870 | 0.932 |
| R1 | `afdb` | 0.912 | 0.976 |
| R1 | `mitdb` | 0.865 | 0.939 |

## Windows by class and state (arm P)

| set | class | scored | flagged | too few usable beats | across a gap |
|---|---|---|---|---|---|
| `afdb` | AF | 14191 | 3965 | 1479 | 2 |
| `afdb` | non-AF | 18473 | 134 | 369 | 3 |
| `afdb` | AFL | 335 | 9 | 19 | 0 |
| `afdb` | mixed | 527 | 65 | 22 | 0 |
| `afdb` | unknown | 7 | 0 | 0 | 0 |
| `mitdb` | AF | 291 | 143 | 0 | 0 |
| `mitdb` | non-AF | 2894 | 219 | 74 | 0 |
| `mitdb` | AFL | 23 | 2 | 0 | 0 |
| `mitdb` | mixed | 128 | 36 | 2 | 0 |
| `mitdb` | unknown | 2 | 0 | 0 | 0 |
| `nsrdb` | non-AF | 53937 | 624 | 383 | 0 |
| `nsrdb` | unknown | 4 | 0 | 9 | 0 |

In arm R1, the AFL windows of `afdb` are 355 scored and 7 flagged. The AFL windows of `mitdb` are
23 scored and 20 flagged.

## Beat types that the shipped classifier gave (arm P)

The rule does not flag a window in which 25 % or more of the beats are not `N`.

| set | class | `N` | `S` | `V` | `U` |
|---|---|---|---|---|---|
| `afdb` | AF | 58.1 % | 12.0 % | 2.1 % | 27.7 % |
| `afdb` | non-AF | 81.5 % | 2.5 % | 0.4 % | 15.6 % |
| `mitdb` | AF | 77.2 % | 13.8 % | 4.4 % | 4.6 % |
| `mitdb` | non-AF | 86.2 % | 2.8 % | 1.3 % | 9.7 % |
| `nsrdb` | non-AF | 98.8 % | 0.5 % | 0.0 % | 0.7 % |

## Record level

Class Z has no fibrillation and no flutter. Class L has a fibrillation share below 30 %. Class H has
a share of 30 % or more. No record is in class F.

| arm | class | records | `no-af` | `occasional-irregular` | `possible-af` |
|---|---|---|---|---|---|
| P | Z | 58 | 48 | 5 | 5 |
| P | L | 14 | 12 | 2 | 0 |
| P | H | 17 | 5 | 5 | 7 |
| R1 | Z | 58 | 45 | 5 | 8 |
| R1 | L | 16 | 5 | 10 | 1 |
| R1 | H | 17 | 0 | 1 | 16 |
| R2 | Z | 58 | 52 | 4 | 2 |
| R2 | L | 2 | 1 | 0 | 1 |
| R2 | H | 6 | 0 | 0 | 6 |

- The five class Z records that read `possible-af` in arm P are all in `mitdb`. No `nsrdb` record
  reads `possible-af` in any arm.
- The five class H records that read `no-af` in arm P have fibrillation shares of 63 %, 72 %, 81 %,
  95 % and 100 %.
- Rank correlation of the flagged share with the fibrillation share: 0.578 in arm P (89 records),
  0.699 in arm R1 (91 records), 0.518 in arm R2 (66 records).

## What the outcome means

The pre-statement fixed these meanings before the read.

- **Gates missed.** `afScreen` stays `experimental`. This study changes no threshold and no code.
- **The path before the rule loses most of the sensitivity.** On `afdb`, the rule flags 81.2 % of the
  fibrillation windows from reference beats, and the shipped path flags 27.9 %. The beat-type table
  shows the cause. The classifier gives 41.9 % of the beats in fibrillation windows a type that is
  not `N`. Of all beats there, 27.7 % have the type `U` and 12.0 % have the type `S`. The rule reads
  each of them as ectopy.
- **The rule alone also misses the sensitivity floor.** Arm R1 gives 81.2 % on `afdb` against a floor
  of 85 %, and its lower limit is 64.3 % against 80 %. Arm R1 meets the two specificity floors.
- **The two inputs of the rule separate the classes well.** The areas under the curve on `afdb` in
  arm P are 0.939 and 0.972. The thresholds and the ectopy term lose the fibrillation, not the
  inputs.
- **Ectopy causes false alarms.** With every beat typed `N`, the rule reads `possible-af` on 8 of 58
  records without fibrillation. With annotated beat types it reads 2 of 58. The shipped path reads
  5 of 58.

## Against what I expected

| quantity | expected | measured |
|---|---|---|
| arm R1, `afdb`, window sensitivity | 85 % to 97 % | 81.2 %: below my range |
| arm R1, `nsrdb`, window specificity | 90 % to 99 % | 98.8 % |
| arm R1, `mitdb`, window specificity | 60 % to 90 % | 85.3 % |
| arm P, sensitivity | far below arm R1, possibly below 50 % | 27.9 % on `afdb` |
| G1 | missed | missed |

I did not expect that the path misses G3a and G3b too.

## Proposals

1. **Registry:** `afScreen` keeps the grade `experimental`. Its citation gains this sentence: "A
   clear result does not exclude atrial fibrillation." A citation that quotes the measured rates is
   on the page, so it needs the owner's word under the ruling on public-set rates.
2. **Defect, for the residue ledger:** the screen gives `no-af` to a record in which the classifier
   typed most beats `U` or `S`. A beat that the classifier cannot describe is not evidence of ectopy.
3. **Repair, a different unit of work:** the ectopy term of the rule, and possibly its thresholds.
   The three sets of this study then serve as the tuning data. The test of the repair needs a set
   that this study did not read.

## Limits

The limits of the pre-statement hold. No set comes from a chest strap. Windows at a rhythm change
are in no rate. The study gives no predictive value. The rates are for use inside this repository.
