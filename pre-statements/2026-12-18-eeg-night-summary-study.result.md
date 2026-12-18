<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Result: the night summaries of EEGDex against a laboratory scoring (Chrupat)

- **Pre-statement:** `pre-statements/2026-12-18-eeg-night-summary-study.md`, stamped 2026-12-18 03:10:56 GMT.
- **The word of the owner:** given to the coordinator on 2026-12-18, before the list of nights.
- **The read:** one run by the coordinator, at 2026-12-18 18:39:25 UTC. The run printed every table, so it is the read.
- **Scoring tool:** SHA-256 `43c4c3da03a41a17fd663b8ef0eb16b83eb9f6195ae150f1d19915a1acf04bc9`, equal to the pre-statement.
- **Pair file:** SHA-256 `556f5a8cdb016cb5aa8252c19e6fea2ed1816b47838c7d507e34b2d1aa4c6772`. The coordinator holds it. The author did not see it.
- **Text report of the tool:** SHA-256 `fab5287900c56d52d72b7ef991cc97c615d49a2e7ba7356d5a46b05d5385f7ed`.
- **Study name:** Chrupat. The owner gave the name after the stamps of the pre-statement.

## The answer

**Status: FAIL. None of the four primary summaries agrees with the laboratory scoring.**

The status comes from the pool of 497 nights in arm shipped. The tool refused no pair. The check of the page values passed on all 497 nights. Thus the tool read the same values that the page shows.

One set of six agrees on all four primary summaries: `isruc`, with 126 clinic nights. The failures come mostly from two sets: `msl` and `sleep-edfx`. The sections below give the causes that the report shows.

## The nights

| set | nights | reference |
|---|---|---|
| `sleep-edfx` (Sleep-EDF Expanded, cassette and telemetry) | 197 | the hypnogram of the set, older scoring standard |
| `isruc` (ISRUC-Sleep, three subgroups) | 126 | scorer 1 |
| `covisleep` (COVISLEEP) | 93 | the hypnogram file of each night |
| `msl` (the mobile sleep laboratory set) | 60 | the staging file of the set |
| `aauwss` (AAUWSS) | 16 | the manual annotation of each subject |
| `psg-ipa` (PSG-IPA, stage part) | 5 | scorer 1 |
| **all** | **497** | |

The report counts 754 414 epochs. The shipped path left 78 708 of them unscored (10.4 %). The reference left 14 417 unscored (1.9 %). The tool printed these reference labels as unscored: `MISSING` 11, `MOVEMENT TIM` 211 and `SLEEP STAGE ` 1346.

**Condition 1.** The model file names its fit bases. None of the six sets is among them. The coordinator searched the lab texts of the parts before the choice of the model. No figure of the six sets went into that choice.

One part names three of the sets (`covisleep`, `msl`, `aauwss`) for the fit of a heart formula. That formula is not on the EEG path of the page. The EEG reads of these three sets came after the choice of the model. `isruc` had reads of other nets before this study.

## The primary summaries (arm shipped, the pool)

`both`: nights with two values. `cover`: coverage. `inside`: share of nights inside the margin, with the lower bound of its Wilson interval. Each difference subtracts the reference value from the predicted value.

| summary | margin | both | cover | bias | limits of agreement | mean abs. diff. | rho | inside (lower) | rule |
|---|---|---|---|---|---|---|---|---|---|
| `TST` | 0.5 h | 487 | 98.2 % | +0.47 h | −7.03 to +7.97 h | 2.33 h | 0.32 | 47.4 % (43.0 %) | does not agree: inside share, lower bound, bias |
| `SE` | 5 points | 426 | 85.9 % | +6.71 | −19.05 to +32.46 | 9.18 | 0.86 | 51.6 % (46.9 %) | does not agree: coverage |
| `latencySleepMin` | 15 min | 400 | 81.0 % | −30.95 min | −274.7 to +212.8 min | 53.0 min | 0.75 | 69.8 % (65.1 %) | does not agree: coverage |
| `wasoMin` | 30 min | 487 | 98.2 % | +122.3 min | −356.9 to +601.5 min | 145.8 min | 0.57 | 58.7 % (54.3 %) | does not agree: inside share, lower bound, bias |

## The other summaries (arm shipped, the pool)

| summary | margin | both | cover | bias | limits of agreement | mean abs. diff. | rho | inside (lower) | rule |
|---|---|---|---|---|---|---|---|---|---|
| `latencyRemMin` | 30 min | 376 | 77.0 % | +45.6 min | −221.4 to +312.6 min | 70.2 min | 0.39 | 61.4 % (56.4 %) | does not agree: coverage |
| `wakePct` | 5 points | 426 | 85.9 % | −6.71 | −32.46 to +19.05 | 9.18 | 0.86 | 51.6 % (46.9 %) | does not agree: coverage |
| `lightPct` | 10 points | 487 | 98.2 % | +6.61 | −22.03 to +35.25 | 12.39 | 0.44 | 50.7 % (46.3 %) | does not agree: inside share, lower bound, bias |
| `deepPct` | 5 points | 487 | 98.2 % | −8.78 | −35.05 to +17.49 | 11.59 | 0.22 | 34.9 % (30.8 %) | does not agree: inside share, lower bound, bias |
| `remPct` | 5 points | 487 | 98.2 % | +2.17 | −23.03 to +27.37 | 8.22 | 0.40 | 52.8 % (48.3 %) | does not agree: inside share, lower bound |
| `awakenings` | 5 | 487 | 98.2 % | +12.9 | −69.7 to +95.5 | 27.9 | 0.10 | 20.3 % (17.0 %) | does not agree: inside share, lower bound, bias |
| `stageShifts` | 25 % | 487 | 98.2 % | +31.8 % | −253.4 to +317.0 % | 91.8 % | −0.06 | 19.5 % (16.2 %) | does not agree: inside share, lower bound, bias |
| `remPeriods` | 1 | 480 | 97.8 % | +0.77 | −5.56 to +7.10 | 1.73 | 0.49 | 65.8 % (61.5 %) | does not agree: inside share, lower bound, bias |

## Arm masked (report only)

In this arm an epoch that is unscored on one side is unscored on the two sides.

| summary | both | cover | bias | inside (lower) | rule |
|---|---|---|---|---|---|
| `TST` | 487 | 100 % | +1.33 h | 61.4 % (57.0 %) | does not agree: inside share, lower bound, bias |
| `SE` | 426 | 100 % | +7.58 | 56.3 % (51.6 %) | does not agree: inside share, lower bound, bias |
| `latencySleepMin` | 400 | 82.5 % | −39.7 min | 77.5 % (73.2 %) | does not agree: coverage |
| `wasoMin` | 486 | 100 % | +123.7 min | 62.1 % (57.7 %) | does not agree: inside share, lower bound, bias |

The unscored epochs explain a part of the error and not most of it.

## The primary summaries set by set (arm shipped, report only)

| set | nights | `TST`: bias, inside | `SE`: bias, inside | `latencySleepMin`: bias, inside | `wasoMin`: bias, inside |
|---|---|---|---|---|---|
| `isruc` | 126 | +0.14 h, 88.9 %: agrees | +2.11, 84.9 %: agrees | +3.7 min, 90.2 %: agrees | −11.9 min, 84.1 %: agrees |
| `covisleep` | 93 | +0.43 h, 66.7 % | +1.06, 50.0 % | −8.0 min, 86.9 % (misses bias only) | −5.8 min, 71.4 % |
| `msl` | 60 | −7.12 h, 0 % | no value on 60 of 60 nights | +49.0 min, 35.6 % | −19.3 min, 88.3 % (misses bias only) |
| `sleep-edfx` | 197 | +3.10 h, 23.9 % | +13.3, 30.5 % | −131.4 min, coverage 57.9 % | +318.3 min, 25.4 % |
| `aauwss` | 16 | too few nights | too few nights | too few nights | too few nights |
| `psg-ipa` | 5 | too few nights | too few nights | too few nights | too few nights |

On `isruc`, `latencyRemMin`, `wakePct` and `remPeriods` also agree. On `isruc`, `lightPct`, `deepPct`, `remPct`, `awakenings` and `stageShifts` do not agree.

## Absent values (arm shipped)

| summary | predicted side | reference side |
|---|---|---|
| all 12 | no scored epoch: 9 nights | no scored epoch: 1 night |
| `SE`, `wakePct` | scored epochs a minority of the record: 61 nights | none |
| `latencySleepMin` | the record began asleep: 85 nights | the record began asleep: 2 nights |
| `latencyRemMin` | the record began asleep: 85; REM onset not seen: 17; no REM epoch: 4 | began asleep: 2; onset not seen: 1; no REM epoch: 5 |

## What the outcome means

- **The summaries of the page do not agree with a laboratory scoring on this pool.** The four primary summaries miss the rule, and so do the eight others.
- **On standard clinic nights the summaries can agree.** On `isruc` the four primary summaries agree. The pooled rule decides, so this does not change the status.
- **On `msl` the shipped path leaves most of each record unscored.** `SE` has no value on each of the 60 nights, because the scored epochs are a minority of the record. `TST` is 7.1 h short on average, with narrow limits. This points at the path before the stager, not at the stage choice. The report does not show the cause.
- **On `sleep-edfx` the page reads a day-long record as one night.** Most records of the cassette part run for about 20 hours. On 85 nights the predicted series begins asleep, and the reference does so on 2. Thus the sleep latency has no value, and the wake of the day counts as wake after sleep onset. The bias of `wasoMin` on this set is +318 min.
- **The two counts are weak on each set.** `awakenings` and `stageShifts` miss the rule on every set with enough nights. On `isruc` the predicted series has fewer stage shifts than the reference. On `sleep-edfx` it has more.

## Proposals

The owner decides each proposal.

1. **No summary gets a citation of agreement.** Ten summaries stay `experimental`. `awakenings` and `stageShifts` stay `heuristic`. This study raises no grade.
2. **A sentence of caution on the page, beside the night summaries.** A proposal: "A laboratory check found errors larger than the stated margins. Read these values as estimates." The sentence holds no rate.
3. **Two defects go to `briefs/RESIDUE.md` as OPEN rows in this pull request.** One is the unscored majority on `msl`. One is the day-long record that the page reads as one night.
4. **No citation for one set.** A citation of the `isruc` result alone would choose a set after the read. This study does not propose it.
5. **A repair needs nights that this study did not read.** The 497 nights of this study are now read.

## Deviations from the pre-statement

- **Four sets stayed out.** They obey the three conditions, but no licence permits a read, or the source is not known. The sets are `dcsm`, `osasud`, `richsleep` and `yasa-sample`. The pre-statement says that the coordinator removes no night for a different cause. The coordinator stated this before the read.
- **The text report gives fewer statistics than the pre-statement lists.** It gives no interval of the bias, no standard deviation and no median of the absolute difference. The run did not use `--json`. The standard deviation is the width of the limits of agreement divided by 3.92. The rule does not read these values, so the status does not change.

## Limits

- The same function reads the two series. A fault in the definition of a summary is on the two sides, and this study cannot find it.
- One scorer gave each reference series. The `sleep-edfx` series use an older standard: its stages 3 and 4 both map to `deep`.
- The nights are laboratory nights. This study says nothing about a headband at home.
- The margins are choices. A reader with a different need can apply a different margin to the limits of agreement above.
