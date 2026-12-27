<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Plan (2026-12-27): the OxyDex stage network on PSG-Audio

- **Written:** 2026-12-27. Author: the fleet session Petrel, an AI session, for the owner.
- **State:** the final text, for the stamp. It has no GO. Part A has run.
- **It replaces** `oxydex-psga-read.md` of the same day. That text had a stamp, and no run followed it.
  Section 3 has a new rule for a file that the tool cannot read.
- **Rule until the GO:** nobody opens a signal, label, posterior or fit log of this set for part B.

## 1. The question

How well do the stages that OxyDex shows agree with the stages of a person, on nights with a real
oximeter pulse? Part A cannot answer this. Its pulse comes from ECG beats, and it starts from stored
feature tables.

## 2. Earlier use of the set

No fit of a released network used this set, and no text shows a stage score on it. Earlier work used
its stages and its oximetry for a rejected fit and for two apnoea studies. So part B is the first stage
score of these networks on this set. It is not the first read of the set.

These facts come from a search of texts (board #28730). They are not a proof. The result repeats them:

- **The five networks of OxyDex:** the search found no score of them on this set, for all persons.
- **The labels had three uses:** the rejected fit, the Lapat apnoea study, and the OxyDex event study.
  No person is untouched, so no smaller group is cleaner.
- **The Lapat run of the oximeter formula: not blind.** The formula of the Klimbat release ran on this
  set and gave hours of sleep. One pooled result of that study depends on those hours. So it is an
  indirect look at the formula. Part B scores no formula and compares with none.
- **The test networks of the rejected fit: not blind.** They learned from these labels. Their stored
  posteriors and fit logs stay closed.
- **A known bad sign:** the rejected fit did worse on the other sets when it used this set (Klimbat
  oximetry paper, section 4.5). Two causes are possible: other persons, or labels that do not sit
  where the signals are. Gate B1 looks at the second cause.

## 3. The input

- PSG-Audio, 287 recordings, licence CC BY 4.0. Blood oxygen and pulse, both at 1 Hz.
- The stages that a person scored. No machine stage enters. N1 and N2 are light, and N3 is deep.
- An epoch with no stage, or with a tag that is not a stage, has no label. The result counts both.
- The files give the start of each stage and no end. The label of an epoch is the stage that covers its
  middle. There is no label before the first stage.
- **The last stage:** nobody scored its length. An epoch after the start of the last mark has no label,
  and the result counts those epochs.
- **The hour files:** a recording is out if its first file is not hour 1. It is out if an hour is absent.
  It is out if a file starts more than 15 seconds away from the end of the files before it. The start
  is the clock time in the file header.
- **A file that the tool cannot read:** the disk refuses it, or it is shorter than its header says. The
  tool goes on to the last recording, and then it stops before gate B1 with exit 2. It names each such
  file with its error code, and it prints no figure. So a fault does not make the set smaller. Such a stop
  is no read of the set, and the run can start again after the repair and a new word of Kestrel.
- **No usable header time:** a start is absent, or all files of a recording hold the same start. The
  recording stays in, and the result counts it. The header date is not read, so a gap of whole days
  does not show.
- The reader of the signals, and its refusals, come from `tools/oxydex-event-study.mjs`. The tool of
  part B has its own reader for the stage classes.
- The networks are the five of the page file. The road is the road of the page: `oxyNetStages` of
  `oxydex-stager.js`, from the two series. So the feature code of the page is in this test.

## 4. The rule for short nights

An earlier OxyDex study refused each recording with less than 4 hours of scored sleep. That rule is
for event rates, and part B does not copy it. A night with little sleep is a
night that the page also gets. To drop it by its sleep would select nights by their label.

- **In:** a recording with at least 240 epochs (2 hours) that have a human stage, of any class.
- **Out, and counted by reason:** fewer such epochs, no pulse series, no blood oxygen series, or no
  readable stage list.
- **Second view:** the same figures on the nights with at least 4 hours of scored sleep. The result
  shows both views together. The first view is the main one, whatever the figures are.

## 5. Gate B1: do the labels sit where the signals are?

B1 runs no network. It reads the scored stages and the pulse. The pulse is higher in wake than in sleep,
so the difference must be largest when the labels sit at the correct time.

1. **Value of an epoch:** the median pulse of its 30 seconds. It needs at least 15 measured seconds.
2. **Shifts:** the labels move against the pulse by -20 to +20 epochs, in steps of one epoch. That is
   10 minutes to each side, and 41 shifts.
3. **Epochs:** the first 20 and the last 20 epochs of each night stay out. So each shift uses the
   same pulse epochs.
4. **Difference of a night:** mean pulse in wake minus mean pulse in sleep, divided by the standard
   deviation of the night. The night needs 10 epochs of each kind at each shift. If not, B1 leaves it
   out and counts it. In a half of the night the rule is the same: 10 epochs of wake and 10 of sleep
   inside that half, at each shift.
5. **Curve:** the mean of that difference over the nights, for each shift. The best shift is the
   largest value.

**B1 passes only if all of these are true:**

- at least 100 nights are in;
- the best shift is within 2 epochs (1 minute) of zero, in at least 95 % of 2,000 draws of nights;
- the same is true for the first halves of the nights alone, and for the second halves alone;
- the central 95 % of the difference at shift zero is above zero.

The two halves can show a clock that runs away during the night.

**What follows from B1:**

- **Pass:** B2 runs.
- **Fail:** B2 does not run. A fail comes before the count of nights.
- **Fewer than 100 nights in one of the three groups, with no fail:** the verdict is UNDERPOWERED, and
  B2 does not run.
- **A folder that does not hold 287 recordings:** the verdict is UNKNOWN. The tool counts them first,
  opens no file and runs no part.
- If B2 does not run, the result says that this set cannot test the networks in this way. Nobody
  moves the labels and tries again.
- B1 also gives the share of nights whose own best shift is within 1 minute. That is a figure and no
  gate, because the curve of one night is noisy. **No gate sits on single nights.**

The stamp covers this rule and its shifts. **After B1 opens the labels, nobody changes B2.** One command
runs B1 and then B2, so nobody sees B1 before B2 starts. One GO covers both.

### The control run goes first

B1 has no known good answer on real nights yet. Right labels with a weak rise and a slow fall can fail.
So B1 first runs alone on nights whose labels the networks learned from, with a real oximeter pulse.

- That run has its own text, stamp and GO. It runs no network and gives no stage score.
- Its result changes no limit of B1.
- If the control does not pass, PSG-Audio stays closed. A fail there would then have no clear meaning.

**The control passed on 2026-12-27.** Its sentence is: "B1 sees labels that are 90 seconds off." The control
rests on four sets: COVISleep, UCD, and the first and second release of iSLEEPS. CAP gave no night.

- Text of the control: `pre-statements/2026-12-27-oxydex-psga-control.md`, SHA-256
  `a0ca1610ac7a033d76bfe62579a58a3d17c20c7b2b99d051245b113d17feb078`.
- Output of the control: `psga-control-run.txt`, SHA-256
  `ef9dd548d901e1649f397c8741af52f3ca9af203e87868b694909928dc5ee68c`.

**The tool changed after the control.** The control ran with `tools/oxydex-psga-read.mjs` at SHA-256
`eee2456c891af31788c87c5c7cbb4574b468179ac351e4365efdb75392c19052`. The present tool has other bytes, and section 8
names them. The change is the stop for a file that the tool cannot read. These parts changed:

| lines of the present tool | part | change |
|---|---|---|
| 21, 22, 25, 41, 42 | head | two comments, two more imports, and the name of this text |
| 296 to 319 | `read` | an error adds to the list of faults, and the list stops the run before B1 |
| 328 to 337 | new functions | the error code, and the name of the file |
| 373, 374 | `edfSeries` | a header that ends early is a fault |
| 397 to 401 | `setRecords` | each file operation gives the name of its file |
| 411 to 420 | `readSet`, new | a folder that does not list is a fault too |
| 428, 438 to 442 | `verdictObject` | a stopped run is UNKNOWN, with its reason |
| 450 to 460 | `report`, new | a stopped run prints its verdict and the names of the files, and no figure |
| 981 to 986 | `main` | it prints what `report` gives |
| in `selftest` | legs | 13 new legs, and one old leg went out because it asked for the old behaviour |

No line of B1 or B2 changed. The limits of `RULE` and the code from there to the end of `readB2` have the
same bytes in the two tools. On two made-up sets of 120 nights, the old and the new tool print the same
figures.

### What B1 can and cannot see

These figures come from made-up nights only, with 400 draws for each set. The gate uses 2,000 draws. `--measure` of the tool gives them again. "Rise" is the
rise of the pulse in wake, in standard deviations of its slow change. "Slow fall" is the time that the
pulse needs to lose about 63 % of that rise after wake ends.

**All nights late.** 20 made-up sets of 285 nights for each delay, at a rise of 1, 0.5 and 0.25. A
delay of 1 or 2 epochs passed in all sets. A delay of 3, 4 or 5 epochs failed in all sets. So B1 does
not see labels that are all 1 minute late.

**Right labels that fail.** The table gives the count of failed sets of 100 made-up sets.

| nights | slow fall | rise 1 | rise 0.5 | rise 0.25 | rise 0.1 |
|---|---|---|---|---|---|
| 285 | none | 0 | 0 | 0 | 27 |
| 285 | 2 minutes | 0 | 0 | 1 | 62 |
| 285 | 5 minutes | 0 | 1 | 20 | 98 |
| 150 | none | 0 | 0 | 0 | 84 |
| 150 | 2 minutes | 0 | 0 | 3 | 96 |
| 150 | 5 minutes | 0 | 3 | 55 | 99 |

- At a rise of 0.5 or more, right labels failed in at most 3 sets of 100.
- A weak rise with a slow fall makes B1 fail often. At a rise of 0.1 most sets fail.
- A band of 4 epochs fails less often there: 3 in place of 20, and 23 in place of 55. But it passes
  labels that are all 2 minutes late.
- Nobody knows the rise or the slow fall of these persons before B1 runs. So this table does not give
  the chance of a wrong fail on this set.

**Some nights late.** The other nights sit right. The table gives the largest count of late nights, of
285, that B1 passed. The first number is for all 10 made-up sets, the second is for at least one set.

| delay of the late nights | rise 1 | rise 0.5 | rise 0.25 |
|---|---|---|---|
| 5 epochs | 110 / 120 | 110 / 130 | 80 / 120 |
| 10 epochs | 120 / 130 | 110 / 130 | 80 / 120 |
| 20 epochs | 110 / 130 | 100 / 140 | 70 / 130 |
| 5 to 20 epochs, mixed | 160 / 170 | 150 / 170 | 100 / 160 |

So a pass can hide late labels on a quarter of the nights, and in some cases on more than half. The narrower band does not change
these counts. Late labels make the kappa of B2 lower, so the result shows this table beside a pass.

## 6. Read B2, one time

- **Main figure:** pooled four-class kappa of the five networks, each night alone. It covers the
  epochs that the page shows and that have a human stage.
- The central 95 %, over nights drawn again 2,000 times, seed 1.
- Kappa for each night, as quartiles. A night with fewer than two human classes is left out and counted.
- Recall and precision of each class, and the confusion table.
- The count of epochs and nights that the page refuses, by reason.
- `checked`, `excluded` and `eligible` for nights and epochs. No figure of one night leaves the read.

There is no pass line. No earlier figure tells what is good on this set. The figures of part A stand
beside the result, but the sets differ in persons, in pulse source and in the start of the code.
So a difference between A and B has no single cause.

## 7. What follows

- The brief gets one line with the figure and the sentence on earlier use from section 2.
- The page text gets a figure only by its own PR.
- The grade stays `experimental`. These are nights in a clinic, and none holds a ring.
- The read changes no weight, no refusal rule and no choice between models.

## 8. Before the GO

1. Tern reads this draft.
2. The control run of section 5 passes.
3. The final text gets its date, and the SHA-256 of each file that decides a figure. Then the stamps.
4. The ACCEPT of Tern on the stamped text, and the GO of Kestrel.

The tool exists as a local commit, and only made-up nights went through it. Its self-test catches
labels that sit 10 epochs late, a clock that runs away, and a set with too few nights.

**The lock.** The tool opens no recording until a stamped text names the bytes of nine files: the tool,
`oxydex-solo-nights-read.mjs`, `oxydex-event-study.mjs`, `breathing-rate-study.mjs`,
`af-screen-rhythm-study.mjs`, `oxydex-stager.js`, `seqnet-infer.mjs`, `stage-lab-core.mjs` and the
model. The table gives their bytes.

| file | SHA-256 |
|---|---|
| `tools/oxydex-psga-read.mjs` | `6403f4878afa99f2c51945b3c9693aae5fb66d7b51e82dc3fb09a3c9566c9037` |
| `tools/oxydex-solo-nights-read.mjs` | `5eaef931dd4da70279048729bba75c8a11b2750040abf7dc288ebaadd9b5bb94` |
| `tools/oxydex-event-study.mjs` | `e40cb6cf263247119f53bb01f4fa8511afe3cb92881d612793636284a6e7f987` |
| `tools/breathing-rate-study.mjs` | `6f475c91c29c2a898f92221749fbf71ced39ff8dc25d509320beb40dd618b336` |
| `tools/af-screen-rhythm-study.mjs` | `8a5bd8c86b140cdb693faf8d05585add20d39220d3f289603635c9a0e5f4424e` |
| `oxydex-stager.js` | `fe39944df4b08b2a28ce68e637af4d5a0341754a252688e38d49250164b3e16e` |
| `tools/seqnet-infer.mjs` | `30ad476b1d4e0dd5f5e63edae3ae081956159b85d6531e6beec976f7f3444190` |
| `tools/stage-lab-core.mjs` | `91339d2645c2224dedc516791e8eb8cb647a9cfc3480ee67073c26d6cce3bdff` |
| `oxy-klimbat-feature-net-v0.4.0-f16.json` | `a1088b0b5c1af86b6a02e546bc9b73d7ac132aff22236b4842f114621900cb4f` |

The other loaded files decide no figure:

- `argv-guard.mjs` tells if the tool runs as a command.
- `pre-statement-stamp.mjs` checks the stamps. `verdict-emit.mjs` and `verdict-exit.mjs` write the
  verdict and the exit code.
- The study tools load more files for their own studies. This read calls no function of those files.

## 9. Limits that stay

1. **A pass does not prove right labels.** Section 5 gives the count of late nights that can pass.
2. **A fail has more than one cause.** The pulse of these persons may not rise in wake, or it may fall
   slowly. A fail does not separate this from labels at the wrong time. The result says so.
3. **The numbers 240, 100, 20, 2 and 10 are choices.** No measurement on this set supports them.
4. **The start of the first epoch.** The tool uses the start of the page for the labels. The test of
   this used made-up files only.

Fleet-Session: Petrel
