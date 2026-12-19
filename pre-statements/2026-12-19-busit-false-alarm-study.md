<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Plan: how often does Busit give a false alarm?

- **Written:** 2026-12-19, by the fleet session Magpie, an AI session, for the owner.
- **Sources:** the pages and papers of three open sets. The author opened no file of these sets.
- **State:** the read waits for the word of the owner.
- **Version:** 2. Version 1 is `PLAN.v1.md`, with its own stamps. No read ran under it. A review by the session Kestrel found two faults. The digest did not cover the bytes of the signal files, and this text left out one test result. No gate, limit or figure changed.

## The question

Busit 0.1.1 can answer `possible-af` for a recording. How often does it give that answer for people without known atrial fibrillation?

The earlier read could not say this. Its blind set had one recording without fibrillation. In the fit sets, 2 of 58 recordings without fibrillation read `possible-af`.

## What does not change

The study uses Busit at tag `v0.1.1`. It changes no setting, no window and no cut. A recording reads `possible-af` when 30 % or more of its scored windows have a flag. The study calls the function `screen` in `run.mjs`.

| file | SHA-256 |
|---|---|
| `busit2.mjs` | `cf3be69318b6323c8f3ae6b403e275437e5eba576c0b6d162ef0e9301d59d6b2` |
| `rule-2.json` | `765d46ecbddcd14b86e4b23899492c33321337b3eb2683294bf422e07d5a9013` |
| `run.mjs` | `a19ce0c5600232027fbafe65ac15f930f7b92efe2f22a085919d5e5b6296326b` |
| `fa-study.mjs` (the scoring tool of this study) | `577d47f3c06ba0c9fbb980b40568b02869c29853aef04d9e3016b47117b00e02` |
| `convert.mjs` (the conversion of the rate) | `855cb8454abae3cda6bf147de010ce840085a00d42c801a817594dd46b4d0b60` |

## The sets

| set | people | recording | health | licence | role |
|---|---|---|---|---|---|
| Autonomic Aging 1.0.0 | 1121, age 18 to 92, mean 32.5 | one each, 8 to 45 minutes, mean 19, at rest | an examination, a resting ECG and blood tests without a finding | ODbL 1.0 | primary |
| Fantasia 1.0.0 | 40: 20 of age 21 to 34, 20 of age 68 to 85 | one each, 120 minutes, at rest | "rigorously screened" | ODC-By 1.0 | second |
| BUT QDB 1.0.0 | 15, age 21 to 83 | 18, of 24 hours or more, in daily life | not stated | CC BY 4.0 | descriptive |

No earlier work of ours used these sets. The paper of Autonomic Aging gives 35 minutes as the longest recording, and the page gives 45.

## What I expect

Busit looks for uneven intervals. In young people, the heart rate can swing much with each breath. I made normal rhythms with such a swing and gave them to Busit.

- At 17 breaths per minute, a swing of 200 ms got no flag. A swing of 240 ms read `possible-af`.
- At 13 breaths per minute, a swing of 280 ms read `possible-af`. This was so for each of the four conversion methods and each of the three noise levels.
- At 12 breaths per minute, a swing of 280 ms read `occasional-irregular`.
- At 7 breaths per minute, no swing up to 280 ms got a flag.

Thus I expect false alarms mostly in young people with a large swing. The primary set is young. A FAIL is a possible outcome, and it would name a weakness that the model card does not state.

## The primary figure

**The primary figure is the share of the 1121 people in Autonomic Aging that read `possible-af`.**

- Each person is one unit. Each person stays in the denominator, also with the answer `insufficient`.
- A recording that the tool cannot read counts as an alarm. An error thus never helps the rule.
- The limit is the exact one-sided 95 % upper limit (Clopper and Pearson). The result also gives the exact two-sided 95 % interval.

| status | rule |
|---|---|
| PASS | the upper limit is 2 % or less. With 1121 people, this permits 14 alarms at most |
| FAIL | the upper limit is above 2 % |
| UNKNOWN | a file changed, the set is not complete, more than 1 % of the recordings are unread, or more than 10 % read `insufficient` |

**Why 2 %.** A review found unknown fibrillation in 1.4 % of people of 65 years or more (Lowres and others, 2013, Thrombosis and Haemostasis, DOI 10.1160/TH13-02-0165). With more than 2 % false alarms, most alarms in such a group would be false. The limit is a choice. The owner can change it before the read, and a new text with new stamps then replaces this one.

## The second figures, without a status

1. **People of 60 years or more** (Autonomic Aging, age groups 10 to 15): the same share, with limits. People under 60 have their own line. People with no stated age also have one.
2. **Fantasia:** the 20 older people and the 20 younger people, on two lines. With 0 alarms of 20, the upper limit is still 13.9 %.
3. **The answer `insufficient`:** its count and its reasons. A second share uses only the people with an answer.
4. **The wider alarm:** the share that reads `possible-af` or `occasional-irregular`.
5. **Each of the 15 age groups:** counts only.
6. **Short recordings:** the alarms in recordings with fewer than 20 scored windows. In a short recording, few windows decide.
7. **BUT QDB:** counts and the flagged share of each of the 18 recordings, in order of size. It gets no limit, because some people have two or three recordings. Nobody stated their health, so an alarm there is not a false alarm.

The study does not pool the sets, because their recordings differ in length.

## The sampling rate

The earlier sets of Busit have 128, 250 and 360 Hz. Autonomic Aging and BUT QDB have 1000 Hz. The tool filters the signal at 100 Hz and then keeps each fourth sample. The rule gets 250 Hz. Fantasia has 250 Hz and gets no conversion. The tool refuses a rate that has no tested conversion.

I selected this method on made-up signals. The test had 36 recordings with 4 rhythms, 3 levels of noise and 3 seeds. Each method found all the beats and no extra beat.

| method | error of the beat time, 95th percentile |
|---|---|
| no conversion, 1000 Hz | 1.50 ms |
| each fourth sample, no filter | 1.53 ms |
| mean of four samples | 0.92 ms |
| **low-pass at 100 Hz, then each fourth sample** | **0.93 ms** |

The last two are equal for this purpose. I took the low-pass, because it also stops noise above 125 Hz. All four gave the same record answer for each of the 36 recordings.

## The reader

- The tool takes lead II. If no lead has that name, it takes the first channel with ECG in its name.
- It reads the formats 16 and 212.
- A sample with the WFDB code for an absent value is absent, never zero. The tool then uses the longest stretch without such a sample. The result gives the number of these recordings.

## A person with an alarm

An alarm can be true: a person can have fibrillation that nobody found. The study counts each alarm in Autonomic Aging and Fantasia as false. The share is thus an upper figure for the false alarms.

Nobody changes the count after a look at the ECG. The result gives counts only. It names no recording with an alarm, and it makes no statement about the health of a person. Nobody tries to find a person.

## The files

The tool takes one digest over the bytes of each header and each signal file, before and after the read of a set. A difference in Autonomic Aging gives UNKNOWN. A difference in one of the other two sets is in the result.

## The order

1. This text gets its stamps and goes to the owner.
2. The owner gives or refuses the word for the read.
3. A session that is not Magpie does the read. It did not build the rule, and it holds the sets.
4. That session first runs `--check`. It reads the headers and prints counts, rates and channel names. It reads no ECG sample.
5. If `--check` shows a shape that the reader cannot use, the read does not start. A note with its own stamps then states the repair.
6. That session runs `--run` one time. The result holds the output as it fell.

`--run` refuses to start when this text or one of its two signed stamps is absent. If the computer stops the run before its end, the same command can start again, and the result states it.

## What this study cannot show

- It cannot show how well the rule finds fibrillation.
- It says little about old people. The primary set is young.
- The people lay at rest in a laboratory. A chest strap in daily life has more noise, and BUT QDB is too small to answer that.
- The health statement is that of each set. The study cannot check it.
- A recording of 19 minutes has about 40 windows. A night has many more, so the share here does not transfer to a night.

## The sources

- Schumann A, Bär KJ. Autonomic aging – a dataset to quantify changes of cardiovascular autonomic function during healthy aging. Scientific Data, 2022, DOI 10.1038/s41597-022-01202-y. Data: DOI 10.13026/2hsy-t491.
- Iyengar N and others. Age-related alterations in the fractal scaling of cardiac interbeat interval dynamics. American Journal of Physiology, 1996. Data: DOI 10.13026/C2RG61.
- Nemcova A and others. Brno University of Technology ECG Quality Database. PhysioNet, 2020, DOI 10.13026/kah4-0w24.

## Deviations

A change after the stamps is a new file, `PLAN.note-N.md`, with its own stamps, written before the read. This text does not change.
