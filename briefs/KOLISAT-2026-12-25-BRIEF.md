<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

**Status:** IN-PROGRESS — 2026-12-25 (the read is complete, and the study is `FAIL`. **2026-12-26 (Plover):** HF still has no single cause in the table. Causes B and C now have rows in `briefs/RESIDUE.md`, #9012. Cause A has none) · **Created:** 2026-12-25

# Kolisat: PulseDex and HRVDex against public HRV tools

**The study is `FAIL`. No line of the seven passes.** Three lines fail, and four lines have no verdict.
Of the 35 judged figures, 14 pass, 8 fail, 7 have two references that disagree, and 6 have too few records.

## Prior work

- The stamped text is `pre-statements/2026-12-25-kolisat-hrv-agreement-study.md`, SHA-256 `ab77c66b4dfd51f3405b8aa291b631e956f4da99c85c6377b4319b863aa82fc1`.
- Note 1 to that text is the text of the read: `2026-12-25-kolisat-hrv-agreement-study.note-1.md`, SHA-256 `23036f69497b0f03c008055e6382fe3968adc2d59b23ed111f57b77222ffb8a5`.
- `briefs/PHYSIONET-SOFTWARE-ORACLES-2026-10-04-BRIEF.md` holds the earlier work on public reference tools.

## The question

Does each number of PulseDex and HRVDex agree with a public tool that reads the same RR intervals?

- **Arm A:** windows of 5 minutes with normal beats only. PulseDex stands against the reference tools.
- **Arm H:** the same windows. HRVDex computes from a summary.
- **Arm C:** windows with 1 % to 10 % other beats. PulseDex cleans them itself.

An agreement says that a number is the one that its name promises. It says nothing about health.

## The data and the tools

| Set | Source and licence | Records | Role |
|---|---|---|---|
| `nsr2db` 1.0.0 | PhysioNet, <https://physionet.org/content/nsr2db/1.0.0/>, ODC-By 1.0 | 54 | all lines |
| `chf2db` 1.0.0 | PhysioNet, <https://physionet.org/content/chf2db/1.0.0/>, ODC-By 1.0 | 29 | reported, no line |
| `rr-interval-healthy-subjects` 1.0.0 | Irurzun, Garavaglia, Defeo and Thomas Mailland, PhysioNet 2021, <https://physionet.org/content/rr-interval-healthy-subjects/1.0.0/>, CC BY 4.0 | 147 | reported, no line |

| Reference | Tool | Role |
|---|---|---|
| R1 | NeuroKit2 0.3.0, MIT | first reference |
| R2 | hrv-analysis 1.0.6, GPL-3 | second reference |
| R3 | `tools/oracle-beat-statistics.mjs` of this repository | our own second reading of two papers |

The code under test is `main` at `d55c83f25f316e4a779363c7e5ee573f8ecf64cc`. No file of a set is in this repository.

## The two reads

- **The first read stopped with exit code 2 before it printed a figure.** The window picker did not see a hole that starts after the last beat of a window. Note 1 records the stop, the defect and the repair.
- **The second read used the repaired tool and is complete.** It ran one time on 2026-12-25, from 18:06:18Z to 18:36:28Z, with exit code 1.

| Set | Records | Windows, first read | Windows, second read |
|---|---|---|---|
| `nsr2db` | 54 | 1,382 | 1,378 |
| `chf2db` | 29 | 698 | 697 |
| `rr-interval-healthy-subjects` | 147, one of them refused | 3,251 | 3,251 |

The refused file has the reason `not-an-interval`: it holds a value that is no positive number.

## The result on nsr2db

| Line | Status |
|---|---|
| L1 | `FAIL` |
| L2 | `UNKNOWN` |
| L3 | `FAIL` |
| L4 | `FAIL` |
| L5 | `UNKNOWN` |
| L6 | `UNKNOWN` |
| L7 | `UNKNOWN` |

- **Share:** the part of the windows in which the difference is inside the limit of section 8 of the text.
- **Interval:** 95 %, from 2,000 draws of records.
- **Median ratio:** the figure of the app divided by the reference.
- **†:** against our own second reading only. A match there proves no agreement with an outside tool.

| Line | Figure | Status | Reason | Share | 95 % interval | Windows compared | Records | Median ratio |
|---|---|---|---|---|---|---|---|---|
| L1 | mean RR | `PASS` | none | 100.0 % | 100.0 % to 100.0 % | 1,168 of 1,168 | 54 | 1.000 |
| L1 | HR | `PASS` | none | 100.0 % | 100.0 % to 100.0 % | 1,168 of 1,168 | 54 | 1.000 |
| L1 | SDNN | `PASS` | none | 100.0 % | 100.0 % to 100.0 % | 1,168 of 1,168 | 54 | 1.000 |
| L1 | RMSSD | `FAIL` | `share` | 90.8 % | 85.7 % to 94.8 % | 1,168 of 1,168 | 54 | 1.000 |
| L1 | SDSD | `FAIL` | `share` | 90.8 % | 85.7 % to 94.8 % | 1,168 of 1,168 | 54 | 1.000 |
| L1 | pNN50 | `FAIL` | `share` | 92.8 % | 88.1 % to 96.3 % | 1,168 of 1,168 | 54 | 0.999 |
| L1 | pNN20 | `FAIL` | `share` | 95.4 % | 91.6 % to 98.1 % | 1,168 of 1,168 | 54 | 1.000 |
| L1 | SD1 | `FAIL` | `share` | 90.8 % | 85.7 % to 94.8 % | 1,168 of 1,168 | 54 | 1.000 |
| L1 | Porta index | `FAIL` | `share` | 96.6 % | 93.5 % to 98.8 % | 1,168 of 1,168 | 54 | 1.000 |
| L2 | SD2 | `NOT_APPLICABLE` | `references-disagree` | 92.6 % | 88.4 % to 95.5 % | 1,168 of 1,168 | 54 | 1.000 |
| L3 | sample entropy | `PASS` | none | 100.0 % | 100.0 % to 100.0 % | 1,168 of 1,168 | 54 | 1.000 |
| L3 | DFA α1 | `FAIL` | `share` | 94.4 % | 92.5 % to 96.2 % | 1,168 of 1,168 | 54 | 1.005 |
| L3 | DFA α2 | `PASS` | none | 100.0 % | 100.0 % to 100.0 % | 1,168 of 1,168 | 54 | 1.000 |
| L3 | PIP † | `PASS` | none | 100.0 % | 100.0 % to 100.0 % | 1,168 of 1,168 | 54 | 1.000 |
| L3 | IALS † | `PASS` | none | 100.0 % | 100.0 % to 100.0 % | 1,168 of 1,168 | 54 | 1.000 |
| L3 | PSS † | `PASS` | none | 100.0 % | 100.0 % to 100.0 % | 1,168 of 1,168 | 54 | 1.000 |
| L4 | TP | `NOT_APPLICABLE` | `references-disagree` | 25.2 % | 21.8 % to 28.8 % | 1,168 of 1,168 | 54 | 1.496 |
| L4 | VLF | `NOT_APPLICABLE` | `references-disagree` | 6.7 % | 5.2 % to 8.1 % | 1,168 of 1,168 | 54 | 2.337 |
| L4 | LF | `NOT_APPLICABLE` | `references-disagree` | 66.7 % | 63.9 % to 69.4 % | 1,168 of 1,168 | 54 | 1.064 |
| L4 | HF | `FAIL` | `share+median-ratio` | 75.0 % | 71.7 % to 78.1 % | 1,168 of 1,168 | 54 | 1.085 |
| L4 | LF/HF | `PASS` | none | 98.7 % | 97.9 % to 99.4 % | 1,168 of 1,168 | 54 | 0.995 |
| L5 | SD1 | `PASS` | none | 100.0 % | 100.0 % to 100.0 % | 1,168 of 1,168 | 54 | 0.999 |
| L5 | SD2 | `NOT_APPLICABLE` | `references-disagree` | 96.2 % | 95.1 % to 97.3 % | 1,168 of 1,168 | 54 | 1.000 |
| L5 | SD1/SD2 | `NOT_APPLICABLE` | `references-disagree` | 95.4 % | 94.1 % to 96.6 % | 1,168 of 1,168 | 54 | 0.998 |
| L5 | CVI | `PASS` | none | 99.9 % | 99.7 % to 100.0 % | 1,168 of 1,168 | 54 | 1.000 |
| L5 | CSI | `NOT_APPLICABLE` | `references-disagree` | 95.2 % | 93.9 % to 96.5 % | 1,168 of 1,168 | 54 | 1.002 |
| L5 | CV | `PASS` | none | 100.0 % | 100.0 % to 100.0 % | 1,168 of 1,168 | 54 | 1.000 |
| L5 | LFnu | `PASS` | none | 100.0 % | 100.0 % to 100.0 % | 1,168 of 1,168 | 54 | 1.000 |
| L5 | HFnu | `PASS` | none | 100.0 % | 100.0 % to 100.0 % | 1,168 of 1,168 | 54 | 1.000 |
| L6 | SDNN | `UNDERPOWERED` | `records` | 83.3 % | 74.5 % to 90.5 % | 210 of 210 | 36 | 1.009 |
| L6 | RMSSD | `UNDERPOWERED` | `records` | 79.0 % | 70.0 % to 86.4 % | 210 of 210 | 36 | 1.000 |
| L6 | pNN50 | `UNDERPOWERED` | `records` | 82.9 % | 72.6 % to 92.2 % | 210 of 210 | 36 | 0.996 |
| L7 | LF | `UNDERPOWERED` | `records` | 66.5 % | 57.0 % to 75.0 % | 209 of 210 | 36 | 1.035 |
| L7 | HF | `UNDERPOWERED` | `records` | 59.3 % | 48.9 % to 69.2 % | 209 of 210 | 36 | 1.197 |
| L7 | LF/HF | `UNDERPOWERED` | `records` | 72.2 % | 63.8 % to 79.8 % | 209 of 210 | 36 | 1.011 |

- The interval of DFA α1 contains its limit of 95 %, so that fail is close. The intervals of the other seven fails stay below their limits.
- **Four figures of arm A miss both references: TP, VLF, LF and SD2.** That is a sign of an error, and it is no verdict.
- L6 and L7 have 36 records, and the text asks for 40.
- PulseDex left no beats out of a window in arm A of this set.

**The mean difference and the 95 % limits of agreement**, app minus reference, in the unit of each figure:

| Line | Figure | Mean difference | 95 % limits |
|---|---|---|---|
| L1 | mean RR | -7.0e-5 | -0.0572 to 0.0571 |
| L1 | HR | -8.6e-4 | -0.0573 to 0.0556 |
| L1 | SDNN | -7.6e-5 | -0.0056 to 0.0055 |
| L1 | RMSSD | -0.3871 | -4.01 to 3.23 |
| L1 | SDSD | -0.3877 | -4.02 to 3.24 |
| L1 | pNN50 | -0.1467 | -1.50 to 1.21 |
| L1 | pNN20 | -0.0814 | -0.8216 to 0.6589 |
| L1 | SD1 | -0.2741 | -2.84 to 2.29 |
| L1 | Porta index | -0.0142 | -0.3537 to 0.3253 |
| L2 | SD2 | 0.2193 | -1.49 to 1.93 |
| L3 | sample entropy | -2.4e-5 | -6.0e-4 to 5.5e-4 |
| L3 | DFA α1 | 0.0082 | -0.0084 to 0.0247 |
| L3 | DFA α2 | -1.1e-5 | -5.8e-4 to 5.6e-4 |
| L3 | PIP † | 7.1e-4 | -0.0563 to 0.0577 |
| L3 | IALS † | -1.1e-6 | -5.8e-4 to 5.8e-4 |
| L3 | PSS † | 0.0011 | -0.0555 to 0.0576 |
| L4 | TP | 845 | -1830 to 3519 |
| L4 | VLF | 791 | -1721 to 3302 |
| L4 | LF | 35.42 | -457 to 528 |
| L4 | HF | 18.15 | -216 to 253 |
| L4 | LF/HF | -0.0693 | -0.8375 to 0.6988 |
| L5 | SD1 | -0.0249 | -0.0624 to 0.0127 |
| L5 | SD2 | 0.0869 | -0.4148 to 0.5887 |
| L5 | SD1/SD2 | -9.2e-4 | -0.0038 to 0.0020 |
| L5 | CVI | 5.9e-5 | -0.0032 to 0.0033 |
| L5 | CSI | 0.0099 | -0.0161 to 0.0358 |
| L5 | CV | -3.7e-17 | -1.5e-15 to 1.4e-15 |
| L5 | LFnu | 3.2e-16 | -2.5e-14 to 2.5e-14 |
| L5 | HFnu | -8.1e-17 | -1.1e-14 to 1.1e-14 |
| L6 | SDNN | 2.15 | -12.08 to 16.37 |
| L6 | RMSSD | -2.15 | -21.04 to 16.74 |
| L6 | pNN50 | -0.6335 | -5.04 to 3.77 |
| L7 | LF | 26.72 | -1120 to 1174 |
| L7 | HF | 54.45 | -999 to 1108 |
| L7 | LF/HF | -0.0219 | -3.50 to 3.45 |

## The causes

**Code read, tested on made-up windows only.** Swift read the code of PulseDex and of the two references after the read. No bird opened a window of a set for this.

| Figure | Row | What follows |
|---|---|---|
| RMSSD, SDSD, pNN50, pNN20, SD1, Porta index | definition | the guide names the premature rule and its cost |
| SD2 | definition | it comes from SDNN and SD1 |
| DFA α1 | definition, on the side of the reference | the guide says that PulseDex keeps flat boxes. No code change |
| HF | open | three possible causes, and no share of each is known |
| VLF | definition, on the side of the references | their segments are too short for the slow part of the band |
| TP | definition, on the side of the references | it follows VLF |
| LF | definition, on the side of the references | the 64 s segment of hrv-analysis moves power across the band edges |

The guide can say that PulseDex reads slow power that the two tools leave out. It cannot say that PulseDex is better.

### RMSSD and the figures of L1

- PulseDex has a rule for premature beats. The rule reads the raw intervals, not the flags of the cleaner.
- The rule marks an interval that is 10 % below the local median and 10 % below the interval before it. PulseDex leaves out the differences at that interval.
- The references use all differences of the cleaned series. So the two sides read one series, but not the same differences.
- A beat that the cleaner changed does not lose its differences for that reason alone. With 4 long intervals, the cleaner changed all 4, and RMSSD was equal in 8 of 8 windows.
- A beat that the cleaner did not change can lose its differences. With 4 dips of 15 %, PulseDex gave 0.58 of the reference in 8 of 8 windows.
- **The cost is a true limit.** The rule can drop differences of a beat that a label calls normal.
- An earlier test had 200 made-up windows. PulseDex was equal to the plain formula in 100 of 100 windows with no planted short beat. It was equal in 7 of 100 windows with four short beats.
- Section 7 of the text did not see this difference.
- This does not show which value is better.

### DFA α1

- NeuroKit2 leaves out each box with almost no variance. PulseDex takes the mean over all boxes, as Peng 1995 does.
- A box of 4 beats is flat when 3 intervals in a row are equal. That occurs often when the intervals move in steps of 1/128 s and the variability is low.
- With such steps and low variability, 0 of 16 windows were inside 2 %. With smooth input, 56 of 56 were inside.
- A copy of the PulseDex formula without the flat boxes was equal to NeuroKit2 to 3 decimals in all cases.

### VLF, TP and LF

- PulseDex reads the 300 s as one piece, from 0.003 Hz. NeuroKit2 uses segments of 150 s and drops each row below 0.0133 Hz.
- hrv-analysis uses segments of 64 s. Such a segment loses slow waves, and it spreads a tone across the band edges.
- The test used tones of 450 ms² at a known frequency:

| Tone at | Band | PulseDex | NeuroKit2 | hrv-analysis |
|---|---|---|---|---|
| 0.010 Hz | VLF | 418 | 96 | 179 |
| 0.020 Hz | VLF | 444 | 429 | 514 |
| 0.033 Hz | VLF | 443 | 366 | 328 |
| 0.050 Hz | LF | 440 | 449 | 389 |
| 0.100 Hz | LF | 446 | 451 | 448 |
| 0.140 Hz | LF | 446 | 430 | 383 |

- **Cause B of HF also touches VLF and LF** on a record with a curved trend. The test was an LF tone of 200 ms² on such a trend. PulseDex gives 220, and the two tools give 201 and 202. The VLF of that test has no known power.

### HF, still open

- **Cause A, in the references:** they interpolate the series, and that loses power at the top of the band. The test was a tone of 450 ms² at 0.36 Hz. PulseDex gives 449, and the two tools give 379 and 407.
- **Cause B, in PulseDex:** it removes only a straight line and uses no taper. A curved trend then leaks into HF. The test was a tone of 50 ms² on a curved trend. PulseDex gives 59, and the two tools give 50 and 51. This is a fault of accuracy.
- **Cause C, in PulseDex:** it prints a band of 1 ms² or more as a whole number. Near 3 ms² that step is large.
- The share of each cause on real records is not known.

## What the author expected

Section 11 of the text, as written:

> I wrote this before any read. It comes from the source code and not from a comparison.
>
> | Line | I expect | Why it can fail |
> |---|---|---|
> | L1 | pass | a definition that I read wrongly in the fixed version of R1 |
> | L2 | pass | a short window at a slow rate has a larger end effect |
> | L3 | can fail | sample entropy can count its pairs in another way, and the fragmentation figures react to the 7.8125 ms step |
> | L4 | unknown | R2 cuts its series into parts of 64 s, and R1 cuts the 300 s into parts of at most 150 s, so VLF has very few points in both. They then disagree there |
> | L5 | pass | the same cause as L2 |
> | L6 | can fail | PulseDex refuses a window with too many beats that it cannot repair, and arm C goes up to 10 %. The reason is then `answers` |
> | L7 | can fail | the same refusals, and LF missed its limit on made-up intervals |
>
> **The power against the true tone.** The made-up intervals hold three tones of known power. Each number is the median power of a tool divided by the true power, over 36 windows.
>
> | Band | Arm A: R1 | Arm A: R2 | Arm A: PulseDex | Arm C: R1 | Arm C: PulseDex |
> |---|---|---|---|---|---|
> | VLF | 0.95 | 1.17 | 1.01 | 0.95 | 1.03 |
> | LF | 1.01 | 1.01 | 1.00 | 1.02 | 0.91 |
> | HF | 1.00 | 1.02 | 1.05 | 0.94 | 1.02 |
>
> If LF of arm C fails in L7, this table points to PulseDex: it lost 9 % of the true LF, and R1 was 2 % high.
> For HF of arm C it points to R1, which lost 6 %. Real records have no known tone, so the read cannot repeat this test.
>
> Thus I do not expect a `PASS` of the study. The most probable result is `FAIL`, and the lines that pass keep their value.
> I do not change a limit because of this table.

**The expectation for L1 was wrong.** The text expected a pass, and L1 fails. It also expected a pass for L2 and L5, and both have no verdict.

## The other two sets

The study gives no status to these figures. The tables only report them.

### chf2db

| Arm | Figure | Share inside the limit | 95 % interval | Windows compared | Records | Median ratio |
|---|---|---|---|---|---|---|
| A | mean RR | 100.0 % | 100.0 % to 100.0 % | 351 of 351 | 24 | 1.000 |
| A | HR | 100.0 % | 100.0 % to 100.0 % | 351 of 351 | 24 | 1.000 |
| A | SDNN | 100.0 % | 100.0 % to 100.0 % | 351 of 351 | 24 | 1.000 |
| A | RMSSD | 94.6 % | 88.5 % to 98.8 % | 351 of 351 | 24 | 1.000 |
| A | SDSD | 94.6 % | 88.5 % to 98.8 % | 351 of 351 | 24 | 1.000 |
| A | pNN50 | 97.4 % | 94.5 % to 99.4 % | 351 of 351 | 24 | 0.999 |
| A | pNN20 | 98.0 % | 95.0 % to 100.0 % | 351 of 351 | 24 | 1.000 |
| A | SD1 | 94.6 % | 88.5 % to 98.8 % | 351 of 351 | 24 | 1.000 |
| A | Porta index | 97.7 % | 94.0 % to 100.0 % | 351 of 351 | 24 | 1.000 |
| A | SD2 | 93.4 % | 88.0 % to 97.5 % | 351 of 351 | 24 | 1.000 |
| A | sample entropy | 100.0 % | 100.0 % to 100.0 % | 351 of 351 | 24 | 1.000 |
| A | DFA α1 | 57.0 % | 37.5 % to 73.9 % | 351 of 351 | 24 | 1.014 |
| A | DFA α2 | 100.0 % | 100.0 % to 100.0 % | 351 of 351 | 24 | 1.000 |
| A | PIP † | 100.0 % | 100.0 % to 100.0 % | 351 of 351 | 24 | 1.000 |
| A | IALS † | 100.0 % | 100.0 % to 100.0 % | 351 of 351 | 24 | 1.000 |
| A | PSS † | 100.0 % | 100.0 % to 100.0 % | 351 of 351 | 24 | 1.000 |
| A | TP | 21.1 % | 15.1 % to 27.2 % | 351 of 351 | 24 | 1.569 |
| A | VLF | 11.1 % | 7.3 % to 14.9 % | 351 of 351 | 24 | 2.195 |
| A | LF | 59.5 % | 54.0 % to 65.1 % | 351 of 351 | 24 | 1.104 |
| A | HF | 78.9 % | 74.4 % to 83.4 % | 351 of 351 | 24 | 1.059 |
| A | LF/HF | 96.6 % | 94.3 % to 98.3 % | 351 of 351 | 24 | 1.009 |
| H | SD1 | 100.0 % | 100.0 % to 100.0 % | 351 of 351 | 24 | 0.999 |
| H | SD2 | 96.9 % | 94.5 % to 98.7 % | 351 of 351 | 24 | 1.000 |
| H | SD1/SD2 | 96.3 % | 93.9 % to 98.2 % | 351 of 351 | 24 | 0.998 |
| H | CVI | 100.0 % | 100.0 % to 100.0 % | 351 of 351 | 24 | 1.000 |
| H | CSI | 96.3 % | 93.9 % to 98.2 % | 351 of 351 | 24 | 1.002 |
| H | CV | 100.0 % | 100.0 % to 100.0 % | 351 of 351 | 24 | 1.000 |
| H | LFnu | 100.0 % | 100.0 % to 100.0 % | 351 of 351 | 24 | 1.000 |
| H | HFnu | 100.0 % | 100.0 % to 100.0 % | 351 of 351 | 24 | 1.000 |
| C | SDNN | 51.7 % | 37.7 % to 64.8 % | 346 of 346 | 26 | 1.143 |
| C | RMSSD | 66.5 % | 59.3 % to 73.1 % | 346 of 346 | 26 | 1.064 |
| C | pNN50 | 61.6 % | 54.6 % to 68.7 % | 346 of 346 | 26 | 1.107 |
| C | LF | 55.5 % | 45.6 % to 65.4 % | 346 of 346 | 26 | 1.136 |
| C | HF | 34.1 % | 23.8 % to 45.0 % | 346 of 346 | 26 | 1.763 |
| C | LF/HF | 55.2 % | 43.8 % to 66.2 % | 346 of 346 | 26 | 0.813 |

### rr-interval-healthy-subjects

This set has no beat labels, so it has no arm C. A window can cross a joint that no file marks.

| Arm | Figure | Share inside the limit | 95 % interval | Windows compared | Records | Median ratio |
|---|---|---|---|---|---|---|
| A | mean RR | 100.0 % | 100.0 % to 100.0 % | 3,245 of 3,245 | 146 | 1.000 |
| A | HR | 100.0 % | 100.0 % to 100.0 % | 3,245 of 3,245 | 146 | 1.000 |
| A | SDNN | 100.0 % | 100.0 % to 100.0 % | 3,226 of 3,245 | 146 | 1.000 |
| A | RMSSD | 69.4 % | 65.3 % to 73.6 % | 3,226 of 3,245 | 146 | 1.000 |
| A | SDSD | 69.4 % | 65.2 % to 73.5 % | 3,226 of 3,245 | 146 | 1.000 |
| A | pNN50 | 81.1 % | 77.1 % to 85.1 % | 3,226 of 3,245 | 146 | 0.986 |
| A | pNN20 | 85.3 % | 82.3 % to 88.3 % | 3,226 of 3,245 | 146 | 0.999 |
| A | SD1 | 69.3 % | 65.1 % to 73.5 % | 3,226 of 3,245 | 146 | 1.000 |
| A | Porta index | 88.4 % | 85.6 % to 91.0 % | 3,226 of 3,245 | 146 | 1.000 |
| A | SD2 | 88.7 % | 85.9 % to 91.3 % | 3,226 of 3,245 | 146 | 1.000 |
| A | sample entropy | 100.0 % | 100.0 % to 100.0 % | 3,226 of 3,245 | 146 | 1.000 |
| A | DFA α1 | 95.8 % | 93.8 % to 97.4 % | 3,226 of 3,245 | 146 | 1.003 |
| A | DFA α2 | 100.0 % | 100.0 % to 100.0 % | 3,226 of 3,245 | 146 | 1.000 |
| A | PIP † | 100.0 % | 100.0 % to 100.0 % | 3,226 of 3,245 | 146 | 1.000 |
| A | IALS † | 100.0 % | 100.0 % to 100.0 % | 3,226 of 3,245 | 146 | 1.000 |
| A | PSS † | 100.0 % | 100.0 % to 100.0 % | 3,226 of 3,245 | 146 | 1.000 |
| A | TP | 36.2 % | 34.2 % to 38.3 % | 3,226 of 3,245 | 146 | 1.374 |
| A | VLF | 10.6 % | 9.6 % to 11.7 % | 3,226 of 3,245 | 146 | 2.157 |
| A | LF | 67.5 % | 65.5 % to 69.4 % | 3,226 of 3,245 | 146 | 1.005 |
| A | HF | 73.1 % | 71.3 % to 74.8 % | 3,226 of 3,245 | 146 | 0.980 |
| A | LF/HF | 99.5 % | 99.3 % to 99.8 % | 3,226 of 3,245 | 146 | 1.003 |
| H | SD1 | 100.0 % | 100.0 % to 100.0 % | 3,245 of 3,245 | 146 | 0.999 |
| H | SD2 | 99.3 % | 98.9 % to 99.6 % | 3,245 of 3,245 | 146 | 1.000 |
| H | SD1/SD2 | 99.1 % | 98.8 % to 99.5 % | 3,245 of 3,245 | 146 | 0.999 |
| H | CVI | 100.0 % | 100.0 % to 100.0 % | 3,245 of 3,245 | 146 | 1.000 |
| H | CSI | 99.1 % | 98.7 % to 99.4 % | 3,245 of 3,245 | 146 | 1.001 |
| H | CV | 100.0 % | 100.0 % to 100.0 % | 3,245 of 3,245 | 146 | 1.000 |
| H | LFnu | 100.0 % | 100.0 % to 100.0 % | 3,245 of 3,245 | 146 | 1.000 |
| H | HFnu | 100.0 % | 100.0 % to 100.0 % | 3,245 of 3,245 | 146 | 1.000 |

## The Guzik index, outside the lines

The study also read this index. It is outside the 35 judged figures and has no status.
Section 6 of the text gives the reason: the paper uses squared distances, and R1 uses plain distances. Thus the comparison is with the definition of the paper only.

| Set | Share inside the limit | 95 % interval | Windows compared | Records | Median ratio |
|---|---|---|---|---|---|
| `nsr2db` | 92.9 % | 88.4 % to 96.2 % | 1,168 of 1,168 | 54 | 1.000 |
| `chf2db` | 96.0 % | 90.6 % to 99.5 % | 351 of 351 | 24 | 1.000 |
| `rr-interval-healthy-subjects` | 73.7 % | 70.0 % to 77.3 % | 3,226 of 3,245 | 146 | 1.000 |

## What the result changes

- No grade goes up. No grade goes down before a cause is known.
- No guide, card or citation gets a figure of this study in this pull request.
- The code of PulseDex does not change because of this result alone.
- A repair after this read cannot claim a pass on these three sets. That needs a new text and new data.

## Limits

- The windows are 5 minutes long. The study does not judge figures of a whole record.
- The time step of `nsr2db` is 7.8125 ms, and a chest strap gives 1 ms.
- The share counts windows, so a long record weighs more than a short one.
- The result speaks for the commit above only.

## Acceptance

- [x] The text and note 1 have their stamps, and one read is complete.
- [x] This brief holds all 35 judged figures.
- [ ] Each of the eight fails has a row: definition or error. Seven have one, and HF is open.
      2026-12-26 (Plover): the ledger holds cause B as `2026-12-25-a-curved-trend-raises-the-hf-power-of-pulsedex` and cause C as
      `2026-12-25-a-small-band-power-of-pulsedex-shows-as-a-whole-number`. The share of each cause is not known, so the box stays open.
- [x] TP, VLF, LF and SD2 have the same row.
- [ ] Each definition is in the guide, and each error has a repair in its own pull request.
