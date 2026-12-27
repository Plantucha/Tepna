<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
# Control run of gate B1, before PSG-Audio (2026-12-27)

**This is not a blind test.** Earlier studies read these sets more than one time, and the networks
learned from most of these nights. The run asks one thing about a gate. It gives no stage score.

## 1. The question

Gate B1 asks if the scored stages sit where the pulse is. It has no known good answer on real nights yet.
Does B1 pass labels that are known to sit right, and does it fail the same labels
after a move of some epochs?

## 2. The sets

| set | nights in the folder | nights with a pulse channel |
|---|---|---|
| COVISleep | 89 | 78 |
| iSLEEPS, first release | 38 | 38 |
| iSLEEPS, second release | 60 | 60 |
| UCD (PhysioNet `ucddb`) | 25 | the run counts them |
| CAP (PhysioNet `capslpdb`) | 108 | the run counts them |

- **CAP:** a recording is in only if its header names a pulse channel. The names that count are `Pulse`,
  `PR`, `PulseRate` and `Pulse Rate`. A channel with the name `HR` does not count. No pulse comes from an ECG.
- The counts of COVISleep and iSLEEPS come from the hash lists of the fit release. The count of CAP comes
  from the public description of the set. The run reads all headers of CAP to find the pulse channels.
- Nobody adds a set after the run. No other set takes the place of one of these.

## 3. The input

- **COVISleep and iSLEEPS:** the prepared files of the fit, from Klimbat release v0.4.6. Each label file
  and each pulse file must have the SHA-256 of the list of that release. The lists are in section 8.
- **UCD:** the `Pulse` channel, and one stage code for each 30 seconds from the start of the recording.
- **CAP:** the pulse channel, and the stage rows by clock time against the start in the header.
- **Pulse:** a value outside 30 to 200 per minute is absent. For UCD and CAP, the range that the header
  declares blanks no sample, because the samples of UCD go past it.
- **Epoch:** 30 seconds. Its pulse is the median of its seconds, and it needs 15 measured seconds.
- **Classes:** wake, light, deep and REM. A code or a tag that is not a stage has no label.

### Start, gaps and the last stage

- **Start:** in the prepared files, the night starts at the first stage row in the recording. In CAP it
  starts on the grid of the stage rows. The stage rows of a CAP night must share one grid, or the night is out.
- **Gap:** an epoch with no stage row has no label. The code list of UCD has no clock times, so a gap in
  it does not show directly.
- **Length:** a night is out if its label list and its pulse differ by more than 2 epochs.
- **Last stage:** each row of the prepared files and each code of UCD covers one epoch. A CAP row covers
  the length that it gives. So a last stage never goes on to the end of the recording.
- A CAP row with no length has no label.

### Nights that are out

A night is out if it has no pulse channel, or a pulse channel below 1 Hz. It is out with fewer than 240
labelled epochs. A CAP night is also out if its header has no clock time or its text has no stage row. The
result counts each reason.

**A fault of a file puts no night out: it stops the run.** The run stops with `UNKNOWN` before B1 in these cases:

- a file that the disk cannot read, or a recording that is shorter than its header says;
- a UCD or CAP recording with no scoring file, and the result gives their count;
- a folder with another count of nights, or a prepared file that is not the one of the fit.

So a fault of the storage cannot make the pool smaller.

**Repeated nights:** the second release of iSLEEPS can repeat a night of the first. Before B1, the tool
compares the epoch pulse of each night with the nights before it. It moves one night up to 20 epochs to
each side.

Two nights are the same recording if 90 % of their common epochs agree within 0.5 beats per
minute. They need 240 common epochs. The first one stays, and the result counts the other. No label
enters this comparison.

## 4. The rule

The rule of B1 is the same as for PSG-Audio, with no change for the control. It is in the text of part B:
the shifts, the 2,000 draws, the 95 % share, the band of 2 epochs and the three groups of epochs.

| arm | labels | what it decides |
|---|---|---|
| 1 | as they are | it must pass B1 |
| 2 and 3 | 5 epochs late, and 5 epochs early | both must fail |
| 4 and 5 | 3 epochs late, and 3 epochs early | the sentence about B1, and not the pass |

**How arms 2 to 5 fail:** over all epochs, the best shift is not near zero. "Near" is the condition of B1:
at most 2 epochs from zero in 95 % of the draws. A fail for another cause does not count here.

**Why 5 epochs.** The pulse can follow the stage by one epoch with no fault of the labels or of B1. Then
labels 3 epochs late have their best shift at 2, and B1 calls that near. The control must not fail for that
cause alone. A test on made-up nights showed this risk before the stamp, and no real night was open.

B1 permits a best shift of up to 2 epochs. So 5 is the smallest move that stays outside the band for each
pool that passes arm 1.

| result | when | what follows |
|---|---|---|
| PASS | arm 1 passes, and arms 2 and 3 fail | the stamp of part B can follow |
| FAIL | arm 1 fails, or arm 2 or 3 passes | PSG-Audio stays closed |
| UNDERPOWERED | nothing failed, and arm 1 has fewer than 100 nights in one of its three groups | PSG-Audio stays closed |
| UNDERPOWERED | nothing failed, and arm 2 or 3 has fewer than 100 nights over all epochs | PSG-Audio stays closed |
| UNKNOWN | one of the stops of section 3 | B1 did not run, so the run can start again after the repair |

After a PASS, arms 4 and 5 give the sentence that goes into the text of part B:

- **Both fail:** "B1 sees labels that are 90 seconds off."
- **One or both pass:** "B1 sees labels that are 150 seconds off." The text then names each direction that
  B1 cannot see at 90 seconds.
- An arm with fewer than 100 nights gives no claim of 90 seconds. The result names its direction too.

- To count in a group, a night needs 10 epochs of wake and 10 of sleep there. This holds at each shift.
- Each half of the night needs 100 such nights. **The pool can be too small.**
- The text of the result says which line applies. No line changes B1.
- **If the control fails, PSG-Audio stays closed. No second control follows on these sets.**

## 5. What the result gives

- The status, the sentence about B1, and the figures of B1 for the five arms.
- For each set, the count of nights and the reasons of the nights that are out.
- The best shift of the labels as they are, for the pool.
- For each set, the mean curve and its best shift.
- If a set has its best shift away from zero, the text of the result names that set.
- A set with fewer than 5 nights gives its count and no curve. So no figure of one night shows.
- No name of a night, and no path.

## 6. What made-up nights say

`--measure` gives these figures. Each cell has 40 made-up sets with labels that sit right, and 400 draws.
"Rise" is the rise of the pulse in wake, in standard deviations of its slow change.

| shape of the pulse | rise 1 | rise 0.5 | rise 0.25 | sentence after a pass |
|---|---|---|---|---|
| rise and fall with the stage | 40 and 40 | 40 and 40 | 40 and 40 | 90 seconds |
| slow fall, 2 epochs | 40 and 40 | 40 and 40 | 40 and 40 | 90 seconds |
| slow fall, 5 epochs | 40 and 40 | 40 and 40 | 37 and 38 | 90 seconds |
| the pulse follows the stage by 1 epoch | 40 and 40 | 40 and 40 | 40 and 40 | 150 seconds, not late |
| the pulse follows the stage by 2 epochs | 40 and 40 | 40 and 40 | 40 and 40 | 150 seconds, not late |
| the pulse leads the stage by 1 epoch | 40 and 40 | 40 and 40 | 40 and 40 | 150 seconds, not early |

Each cell gives the count of passes of 40, for 141 nights and then for 201 nights. The last column holds
for each set that passed. "Not late" means that B1 cannot see labels 90 seconds late.

## 7. Limits

- The control is not blind.
- **A pass rests mostly on arm 1.** The curve moves with the labels. So arms 2 and 3 fail almost always when
  arm 1 passes, and they add little.
- The draws take nights and not persons. One person can have more than one night in the pool, so the
  intervals can be too narrow.
- "Labels that sit right" is what the fit used. Nobody checked each night against a second clock.
- The pulse of the prepared files is the mean of each second. For UCD and CAP it is the median.
- The sets hold different devices and patients than PSG-Audio. A pass says that B1 can work on real
  nights. It does not say that the labels of PSG-Audio sit right.
- A channel with the name `Pulse` or `PR` can hold something else than a pulse rate. The tool sees that
  only when the values are outside 30 to 200.

## 8. The files

The tool refuses to run until this text has a stamp and names these bytes. One command reads all sets one time.

| file | SHA-256 |
|---|---|
| `tools/oxydex-psga-control.mjs` | `42e417d2636d4ba89eb7de837e42f44adab1454f6a70d66cd3946449b2d53059` |
| `tools/oxydex-psga-read.mjs` | `eee2456c891af31788c87c5c7cbb4574b468179ac351e4365efdb75392c19052` |
| `tools/oxydex-solo-nights-read.mjs` | `5eaef931dd4da70279048729bba75c8a11b2750040abf7dc288ebaadd9b5bb94` |
| `tools/oxydex-event-study.mjs` | `e40cb6cf263247119f53bb01f4fa8511afe3cb92881d612793636284a6e7f987` |
| `tools/breathing-rate-study.mjs` | `6f475c91c29c2a898f92221749fbf71ced39ff8dc25d509320beb40dd618b336` |
| `tools/af-screen-rhythm-study.mjs` | `8a5bd8c86b140cdb693faf8d05585add20d39220d3f289603635c9a0e5f4424e` |
| `oxydex-stager.js` | `fe39944df4b08b2a28ce68e637af4d5a0341754a252688e38d49250164b3e16e` |
| hash list `prepared-covisleep.sha256` | `0c72ecdf63ff9e9d2d1f97332d47982e023f08f1e738277d86de1a3db9cb8577` |
| hash list `prepared-isleeps.sha256` | `42cd8d5682d6ead2437eb1458a5d7a3ba257b7817bbfbca05ce6d9c026e0868d` |
| hash list `prepared-isleeps2.sha256` | `0a14da7660a0370e61cc7c0eefdbe21846e3f4f580716f14b7d429bdcc146c29` |

**Readers of the oximeter fit.** The prepared files of COVISleep and iSLEEPS are the output of its
preparation scripts. The reader of those files and the readers of UCD and CAP are new code in the control
tool, with the same codes and the same clock rule. They differ from the fit in four points:

1. No pulse comes from an ECG or from a channel with the name `HR`.
2. A CAP row with no length has no label. The fit gave it one epoch.
3. A night whose labels and pulse differ in length by more than 2 epochs is out.
4. The prepared pulse is cut to 30 to 200 per minute. The preparation kept 20 to 250.
