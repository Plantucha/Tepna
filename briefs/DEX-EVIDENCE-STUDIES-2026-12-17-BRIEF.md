<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

**Status:** DONE — 2026-12-25 (studies 1, 2 and 3 are read; two proposals wait for the owner, see Acceptance; `briefs/DEX-STUDY-SERIES-2026-12-22-BRIEF.md` holds the next studies) · **Created:** 2026-12-17

# The evidence studies that the Dex metrics need most

The owner asked on 2026-12-17 in chat for a check of all Dexes and a chart of the most needed
studies. The owner then ruled: "write brief about it. execute 1,3". This brief holds the chart, the
conduct that each study follows, and the design of studies 1 and 3.

## Prior work

Rule 0: `RRacc vs EDR agreement accelerometer respiratory rate validation` →
`docs/ECGDEX-RRACC-EDR-AGREEMENT-2026-09-01.md`, `ecgdex-registry.js`,
`briefs/DEEP-AUDIT-VI-2026-09-01-BRIEF.md`. A second search for a validation registry gave
`audits/DEX-VALIDATION-STATUS.md` and `briefs/BADGE-COVERAGE-AUDIT-BRIEF.md`. A third search gave
`briefs/PRE-STATEMENT-STAMPS-2026-12-09-BRIEF.md`.

`audits/DEX-VALIDATION-STATUS.md` named the gap on 2026-06-21: no agreement number against a
reference existed. Later work closed parts of it for the stage models and for the apnoea estimate.
No document ranks the metrics that still wait.

## Why

Each node registry gives every metric an evidence grade. The two lowest grades are `experimental`
and `heuristic`. A count on main at `84c7f5807` shows how many metrics carry them. The count comes
from a text parse of the registry files, so a row can be wrong by a few.

| Node | Low grade at `basic` or `advanced` depth | Low grade at `research` depth |
|---|---|---|
| OxyDex | 58 | 50 |
| EEGDex | 14 | 5 |
| ECGDex | 12 | 15 |
| PulseDex | 7 | 18 |
| HRVDex | 6 | 17 |
| MotionDex | 5 | 13 |
| GlucoDex | 3 | 5 |
| PpgDex | 2 | 26 |
| CPAPDex | 0 | 3 |

A reader sees the first column on the main cards. A study that moves those metrics changes what the
suite can claim.

## Scope

### The ranking rule

Four facts rank a study:

1. how visible its metrics are;
2. how many metrics one study settles;
3. whether open data with a reference is on disk;
4. how large the work is.

### The chart

| Rank | Study | Metrics that it settles | Reference | Size |
|---|---|---|---|---|
| 1 | EEG night summaries against laboratory scoring | 8 at `basic` and 5 at `advanced` depth in EEGDex | the scored hypnograms of the held-out clinic nights | small |
| 2 | Breathing rate: which estimator agrees with a belt | 6 in 4 nodes: `edrResp`, `rraccRate`, `edrAgreement`, `edrDisagree`, the PpgDex `respRate`, the OxyDex `breathsPerMin` | the effort belt of open sleep-laboratory sets | medium |
| 3 | The AF screen against annotated rhythm | 3 in ECGDex: `afScreen`, `afIrregularity`, `afEntropy` | open rhythm-annotated ECG sets | small |
| 4 | OxyDex event indices against laboratory scoring | about 10 at `advanced` depth: hypoxic burden, periodic breathing, arousal index and their kin | the open sets with scored events | medium |
| 5 | PPG beat timing, then stages from PPG beats | a device line, not single cards | open sets with PPG and ECG together; the survey is open | large |
| 6 | Stage consensus by motion vote, and body position | 1 `heuristic` card and 2 position metrics | open sets with an accelerometer and laboratory scoring; their fit is not checked | medium |
| 7 | The composite scores | 10 at `basic` depth in 5 nodes | none exists | a ruling, not a study |

Study 2 answers a result that the repository already holds. The agreement of `rraccRate` with
`edrResp` is negative on 45 real nights. Neither signal is a reference, so that result cannot say
which estimator is wrong. A belt can.

Study 7 has no reference by its nature. The owner rules whether each score gets a definition, a
lower depth, or removal.

### The conduct of every study

1. A pre-statement fixes the data, the code under test, the statistics and the grade rule.
   `tools/pre-statement-stamp.mjs` stamps it before any score exists.
2. The code under test is the shipped function at a named commit. The study does not edit it.
3. Only openly licensed data counts as evidence. The owner's own nights can decide a card, and they
   stay private.
4. A known-answer test proves the scoring tool on made-up input before it reads real data.
5. A session that fitted or tuned a model loads no held-out label. The coordinator runs those reads.
6. The result proposes a grade. The grade change is its own pull request, with the measured numbers
   in the registry citation.
7. A negative result is a result. The study reports it and proposes the lower grade or the repair.

### Study 1: EEG night summaries

- **Code under test:** `EEGDSP.sleepArchitecture` in `eegdex-dsp.js`. It turns a four-class stage
  series into 12 summaries.
- **Input:** two stage series for each night: the series of the built-in stage network, and the
  laboratory series mapped to the same four classes.
- **Method:** the function reads both series. The difference of each summary is the error of the
  night.
- **Statistics:** bias, limits of agreement, mean absolute error, rank correlation, and the share of
  nights inside a margin that the pre-statement fixes.
- **Who runs it:** Finch writes the pre-statement and the tool. The coordinator runs the tool on the
  held-out nights and returns pooled tables only.

### Study 3: the AF screen

- **Code under test:** `ECGMorph.afScreen` in `ecgdex-morph.js`, and the path that feeds it from
  raw ECG.
- **Data:** open ECG sets with rhythm annotation. Sets with atrial fibrillation give sensitivity.
  Sets with normal rhythm and with ectopy give specificity.
- **Arm R:** the screen reads beat times from the reference annotation. This arm tests the rule
  alone.
- **Arm P:** the shipped detector and beat classifier read the raw ECG, then the screen runs. This
  arm tests what the page shows.
- **Levels:** each 32-beat window against the annotated rhythm, and the verdict of each record
  against its share of annotated fibrillation.
- **Limit:** the sets were not recorded with the chest strap. A pass supports `emerging`, not
  `validated`.

## The order

1. This brief.
2. Study 3: pre-statement, stamp, tool with its known-answer test, run, report. **Read on 2026-12-17
   and again on 2026-12-19.** The shipped rule failed the first study, and the Busit rule replaced it.
   The Busit rule then failed its false-alarm study. So `afScreen` went back to `experimental`. The
   result is `pre-statements/2026-12-19-busit-false-alarm-study.result.md`.
3. Study 1: pre-statement, stamp, tool with its known-answer test, hand-off to the coordinator.
   **Read on 2026-12-18** (#8172). No summary met the rule, so the result proposes no higher grade for
   the 12 summaries. It holds no proposal for the thirteenth EEGDex metric, `hypnogram`. The result is
   `pre-statements/2026-12-18-eeg-night-summary-study.result.md`.
4. Each grade proposal as its own pull request.
5. Study 2, after the owner confirms the rank. **Read on 2026-12-19.** `edrResp` of ECGDex met all
   five gates, so its rule proposes `emerging`. The PpgDex `respRate` missed two gates and stays
   `experimental`. `rraccRate`, `edrAgreement` and `edrDisagree` have no open set. The result is
   `pre-statements/2026-12-19-breathing-rate-study.result.md`. Round 2 tested a different estimator for
   PpgDex, the median of the epoch rates. It met its lines on 2026-12-23 (#8524), and the grade does not
   change. `briefs/DEX-STUDY-SERIES-2026-12-22-BRIEF.md` holds the next step.

## Acceptance

- The two pre-statements exist under `pre-statements/` and carry a stamp older than the first score.
- Each scoring tool ends its self-test with a pass line and joins the tool test run.
- Each report states the population, the window and every count beside each rate.
- Each of the 16 metrics of studies 1 and 3 has a grade proposal, or a reason for none.

**Met on 2026-12-25** (Tern, board #25316). `hypnogram` has no grade proposal for this reason: the
code under test reads the stage series and gives 12 summaries, so the hypnogram is its input.

Two proposals of the result files wait for the owner. They do not hold this brief open:

1. A sentence of caution beside the night summaries of EEGDex.
2. A sentence in the AF citation of `ecgdex-registry.js`: a clear result does not exclude atrial
   fibrillation. The ECGDex page and its hover text say it already.

VERIFIED-BY tests/dex-tests.js#Finch · AF screen study — the scoring tool proves its window cut, its gates and its verdict on known answers
VERIFIED-BY tests/dex-tests.js#Finch · EEG night summary study — the scoring tool proves its summaries, its rule and its status on known answers

## Trigger

The owner's order of 2026-12-17. Studies 2 and 4 to 6 start on the owner's word.
The owner approved the next studies on 2026-12-22. `briefs/DEX-STUDY-SERIES-2026-12-22-BRIEF.md` holds
their names, their order and their sessions.

## Notes

- Three open sets on the archive disk hold an accelerometer beside laboratory scoring. Study 6 owes
  a check of their sensor site and their licence.
- A separate public repository for the study series is possible. This brief recommends the Tepna
  repository, because the stamp tool and the registries are here. The owner rules.
