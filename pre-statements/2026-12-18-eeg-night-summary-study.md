<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Pre-statement: the night summaries of EEGDex against a laboratory scoring

- **Study:** study 1 of `briefs/DEX-EVIDENCE-STUDIES-2026-12-17-BRIEF.md`.
- **Written:** 2026-12-18 (UTC), before any read of a real night for this study.
- **Author:** the fleet session Finch, an AI session, for the owner.
- **Result file:** `pre-statements/2026-12-18-eeg-night-summary-study.result.md`.

## The question

EEGDex shows 12 night summaries: total sleep time, sleep efficiency, the latencies, the time awake
after sleep onset, the stage shares and three counts. One function computes them from the stage
series of the built-in stage network. No measurement of these summaries against a laboratory
scoring exists. The stage network has its own reads, and those reads give an agreement of epochs.
An agreement of epochs does not tell the error of a summary: errors of epochs can cancel in a sum,
and one wrong epoch at sleep onset can move a latency by many minutes.

This study asks one question. For each summary, does the value from the shipped path agree with
the value from the laboratory stage series of the same night, inside a margin that this text fixes?

## The code under test

- `EEGDSP.sleepArchitecture` in `eegdex-dsp.js`: the function that computes the 12 summaries.
- `EEGDSP.ingestEDF`, `EEGDSP.compute` and `EEGDSP.analyze` in `eegdex-dsp.js`, with the stage
  modules and the model file of the page: the path that gives the predicted stage series.

The code is the code of commit `4ea4262bc` on `main`. The study does not edit it.

| file | SHA-256 |
|---|---|
| `eegdex-dsp.js` | `5228e93d42bc67dad5ba293508185d09554d9e96512ef777b32b968048af5325` |
| `eegdex-stage-features.js` | `18c39c9e92507acfea1bc1a84b36b61d4bd0c620a7fa2bbcb025bca150446c4a` |
| `stage-formula.js` | `7729556ec21db7dce550386a8427dfe57cd752e63b7ae9e6abc62bea707d4323` |
| `eegdex-stage-model.js` | `0f32418369cdc10834f665426400733354609b46c625455cbcf8bf3385b03ba9` |
| `eegdex-stage-net.js` | `53cd2ef87e19e3de825cab28afbc0d555067fd4f5be2a9b86841b3e317a9aa0a` |
| `eeg-stage-net-p88-2026-11-28.json` (the model) | `caa09ae90a2b8a824d4c02d55a084eb84733f2285e0851d0b46d63612935bb04` |
| `tools/eeg-night-summary-study.mjs` (the scoring tool) | `43c4c3da03a41a17fd663b8ef0eb16b83eb9f6195ae150f1d19915a1acf04bc9` |

## The data

The nights are nights of sleep-laboratory sets that the fit of the model did not read. The author
does not hold these sets and does not name them here. The coordinator holds them.

The coordinator makes the list of nights before the read. The list holds every night that obeys
these three conditions:

1. The night is in a set that the fit of the model did not read, for training or for selection.
2. The night has a laboratory stage series in epochs of 30 s.
3. The night has an EDF file.

The coordinator removes no night for a different cause. The result gives the name of each set, the
count of nights of each set, and the SHA-256 of the pair file. If no set obeys condition 1, the
result says so and the status is `NOT_RUN`.

A read of these labels needs the word of the owner. The coordinator does not start the read
without it.

## The two series of a night

**The predicted series.** The command `node tools/eeg-night-summary-study.mjs --stage-edf FILE`
gives it. The command runs `ingestEDF` and then `compute`, the call of the page, with the model
file of the page. The command names no channel, so the reader of the page picks the channel by
its own rule. The series holds `wake`, `light`, `deep`, `REM`, or `null` for an epoch that the
path did not score.

When the reader refuses the file, the night has no predicted series. The pair file has a line for
that night all the same, and the tool counts it as a refused pair.

The command also compares the 12 values that the page shows for the file with the 12 values that
the tool computes from the series. It writes the answer in the field `pageCheck` of the line. One
scored night with a failed check makes the status `UNKNOWN`.

**The reference series.** The label of the scorer for each epoch of 30 s, from the start of the
EDF record, as a string. The tool maps the labels:

| label | class |
|---|---|
| `W` | `wake` |
| `N1`, `N2` | `light` |
| `N3`, `N4` | `deep` |
| `R`, `REM` | `REM` |
| each other string, and no label | unscored |

A label that is a number refuses the night, because a number has more than one coding. The maker
of the pair file writes the strings above.

**Alignment.** Epoch `i` of the two series is the same 30 s of the record. When the lengths differ
by 1 or 2 epochs, the tool cuts the two series to the shorter length. A larger difference refuses
the night.

## The method

The shipped function reads the predicted series and gives 12 values. The same function reads the
reference series and gives 12 values. For each summary, the difference of a night is the predicted
value minus the reference value. For `stageShifts` the difference is in percent of the reference
value.

The function gives no value when it cannot measure one, and it gives a reason. A night goes into
the statistics of a summary only when the two sides have a value. The tool counts the nights with
one value and the nights with none, with each reason.

There are two arms.

- **Arm shipped.** The two series as they are. This is what the page shows. This arm decides.
- **Arm masked.** An epoch that is unscored on one side is made unscored on the two sides. This arm
  shows how much of a difference comes from unscored epochs. It is a report and decides nothing.

## The statistics

For each summary and each arm, over the nights with two values:

- the count of nights, and the coverage: the nights with two values as a share of the nights with
  a reference value;
- the bias: the mean difference, with a 95 % interval from 2000 resamples of nights, seed 20261218
  plus the position of the summary in the list below;
- the standard deviation of the differences and the 95 % limits of agreement, bias ± 1.96 SD;
- the mean and the median of the absolute difference;
- the rank correlation of Spearman between the predicted values and the reference values;
- the count and the share of nights with an absolute difference at or below the margin, with the
  Wilson 95 % interval.

A cell with fewer than 5 nights shows its count and no value.

## The margins

The margins are choices of this text. They come from no fit and from no look at these nights.

| summary | unit of the difference | margin | primary |
|---|---|---|---|
| `TST` | hours | 0.5 | yes |
| `SE` | percent points | 5 | yes |
| `latencySleepMin` | minutes | 15 | yes |
| `wasoMin` | minutes | 30 | yes |
| `latencyRemMin` | minutes | 30 | no |
| `wakePct` | percent points | 5 | no |
| `lightPct` | percent points | 10 | no |
| `deepPct` | percent points | 5 | no |
| `remPct` | percent points | 5 | no |
| `awakenings` | count | 5 | no |
| `stageShifts` | percent of the reference value | 25 | no |
| `remPeriods` | count | 1 | no |

## The rule for one summary

The rule reads arm shipped. A summary **agrees** when all four conditions are true:

1. At least 30 nights have a reference value, and at least 30 nights have two values.
2. The coverage is at least 90 %.
3. The share of nights inside the margin is at least 80 %, and the lower bound of its interval is
   at least 70 %.
4. The absolute bias is not larger than half of the margin.

With fewer than 30 nights the summary has **too few nights**. A summary with enough nights that
misses condition 2, 3 or 4 **does not agree**, and the tool names each missed condition.

The rank correlation is in the report and is not in the rule. A set of nights with almost equal
values gives a low rank correlation without an error of the summary.

## The status

The four primary summaries decide the status of the study.

| status | condition |
|---|---|
| `NOT_RUN` | no pair was scored |
| `UNKNOWN` | the keys of the tool are not the keys of the shipped function, or a check of the page values failed, or more than 5 % of the pairs were refused |
| `UNDERPOWERED` | fewer than 30 nights were scored, or a primary summary has too few nights and none does not agree |
| `FAIL` | one primary summary or more does not agree |
| `PASS` | the four primary summaries agree |

The eight other summaries each get the result of the rule. They do not change the status.

## What the tool does not give

- It gives no agreement of epochs: no kappa, no accuracy and no confusion table. This study is not
  a second read of the stager.
- It gives no figure of one night. Every figure is a figure of the pool or of a set.
- It reads no field of a line of the pair file but `set`, `pred`, `ref` and `pageCheck`.

## The read

- The coordinator runs the tool one time on the pair file, with the tool at the SHA-256 above.
- The author does not see the pair file, a label, or a figure of one night. The author gets the
  pooled report of the tool and the SHA-256 of the pair file.
- If the run stops with an error before it prints a table, a note with its own stamps gives the
  repair. Then the run starts one more time. A run that printed a table is the read.
- A change of the tool before the read needs a note with the new SHA-256. A change of a margin, of
  the rule or of the list of nights is not permitted.

## What the result will propose

For each of the 12 summaries the result gives the table and the result of the rule. For a summary
that agrees, it proposes that the registry cites this study. For a summary that does not agree, it
proposes a lower grade or a sentence of caution on the page, and it logs the cause as a defect when
the report shows one. The owner decides each proposal.

## Limits

- The same function reads the two series. A fault in the definition of a summary is thus on the two
  sides and this study cannot find it. The known-answer checks of the function are a different test.
- One scorer gave each reference series. Two scorers do not give the same series, and this study
  does not correct for that.
- The nights are nights of a sleep laboratory. The page is also used with a headband at home, and
  this study says nothing about that signal.
- The margins are choices. A reader with a different need can apply a different margin to the
  limits of agreement in the result.
