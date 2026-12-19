<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Pre-statement: the breathing rates of ECGDex and PpgDex against two effort belts

- **Study:** study 2 of `briefs/DEX-EVIDENCE-STUDIES-2026-12-17-BRIEF.md`.
- **Written:** 2026-12-19, from documentation and file headers only, before any score on the data below.
- **Confirmed:** the owner confirmed the study on 2026-12-19.
- **Author:** the fleet session Magpie, an AI session, for the owner.
- **Result file:** `pre-statements/2026-12-19-breathing-rate-study.result.md`.

## The question

ECGDex and PpgDex derive a breathing rate from the heart signal. Does that rate agree with the rate
of two effort belts in one sleep recording?

## Which metrics the open sets can test

| metric | node | can an open set test it? |
|---|---|---|
| `edrResp` | ECGDex | yes: ECG and two belts |
| `respRate` | PpgDex | yes: finger pulse wave and two belts |
| `rraccRate` | ECGDex | no: it needs an accelerometer on the chest |
| `edrAgreement`, `edrDisagree` | ECGDex | no: both compare with `rraccRate` |
| `breathsPerMin` | OxyDex | answered before: it failed a held-out test and has the grade `heuristic` |

No open set that we hold has a chest accelerometer together with belts. Thus this study cannot say
whether `rraccRate` or the ECG rate is wrong when the two disagree. It can only say how good the ECG
rate is. A study of `rraccRate` needs a different reference, and it is a different pre-statement.

## The code under test

- `ECGDSP.analyze` in `ecgdex-dsp.js`. The metric `edrResp` is its field `crc.respFromEDR`.
- `PPGDSP.analyze` in `ppgdex-dsp.js`. The metric `respRate` is its field `freq.respRate`.

The hashes below are from commit `0a7d9bda0` on `main`. The study does not edit this code. The run
uses files with these hashes.

| file | SHA-256 |
|---|---|
| `ecgdex-dsp.js` | `c0113ae229f1781ee54cf7161e41ffcc40b7693cc6167a6e24ef110ebf3359ca` |
| `ppgdex-dsp.js` | `7fe0096398874d0a8ffe9f87f6a3bd2f81c8530b2ac34d59dcc59913c02bc433` |
| `tools/breathing-rate-study.mjs` (the scoring tool) | `6f475c91c29c2a898f92221749fbf71ced39ff8dc25d509320beb40dd618b336` |

## The data

| short name | set | records | signals | licence | role |
|---|---|---|---|---|---|
| `challenge` | PhysioNet Challenge 2018, training part | 994 | ECG, chest belt, abdomen belt, 200 Hz | ODC-By 1.0 | primary for `edrResp` |
| `isleeps` | iSLEEPS on figshare, version 2 | 90 of 97 | ECG, finger pulse wave, thorax belt, abdomen belt | CC BY 4.0 | primary for `respRate` of PpgDex |

The seven other files of `isleeps` do not hold two belts. Their headers say so. The tool does not
read them. The patients of `isleeps` had a stroke.

**Earlier use.** Our sleep-stage models used `challenge` as a blind set, and later also in training.
Our apnoea model and the sizing of the apnoea studies used `isleeps`. A search of the repository
found no earlier fit of a breathing rate on either set. The estimators under test were not tuned on them.

**What we know before the read.** An earlier study compared `edrResp` with airflow on 23 private nights. There
a constant of 15 per minute had a smaller error. Its known range is about 14 to 22 per minute. At 24
per minute it can read half of the rate. Thus a failed gate is a probable outcome for `edrResp`.

**Digests.** The digest of each set is the SHA-256 of the sorted `sha256sum` lines of its files. For
`challenge` these are the `.hea` file and the signal `.mat` file of each training record. For
`isleeps` these are all `.edf` files. The sums ran over bytes and gave no signal value.

| set | files | digest |
|---|---|---|
| `challenge` | 1988 | `4d43b081524558767dd724de089d9232bfa5ddf3c7e9e72a5afbe960b05a8dcb` |
| `isleeps` | 97 | `84fc64ca3ef2686284b3f31bd96aeb870615ce03aa8d825ffa24ff1ac54f2a00` |

**Sets that we hold and do not use as evidence here**

| set | reason |
|---|---|
| `psg-audio` | one night is cut into files of one hour, and our apnoea fit used it |
| `psg-ipa` | five nights, under the floor of 60 records |
| `ucddb` | 25 records, under the floor |
| `capslpdb` | 30 records with ECG and two belts, under the floor |
| `slpdb` | 18 records with at most one belt |
| `dcsm` | the licence is not confirmed |
| `dreamt` | it has a restricted licence, and its accelerometer is on the wrist |
| first release of `isleeps` | it has no licence file |

## The reference

The reference is the rate that two belts give together. The tool computes it as follows.

1. It averages each belt down to about 4 Hz.
2. It cuts the record into windows of 300 s, and each window into 5 minutes.
3. For each minute and belt it removes a straight line and applies a Hann window.
4. It takes the power from 0.1 to 0.6 Hz, in steps of 0.0025 Hz. The rate is the largest peak.
5. The rate of the minute is the mean of the two belts.
6. The rate of the window is the median of its minutes.
7. The rate of the record is the median of its windows.

| constant | value | reason |
|---|---|---|
| window | 300 s | the epoch of both shipped paths |
| segment | 60 s | it holds six breaths at the slowest rate of the band |
| band | 6 to 36 per minute | adult breathing in sleep, with a margin on both sides |
| peak half width | 0.035 Hz | the main lobe of a Hann window of 60 s |
| least share of the peak | 50 % of the band power | a noise belt does not reach it |
| half-rate limit | 25 % of the peak power | it finds a peak on the second harmonic |
| largest difference of the belts | 1 per minute | half of the tolerance of gate W |
| least minutes in a window | 3 of 5 | the median then holds most of the window |
| least windows in a record | 12 | one hour |

These constants come from reasoning and from made-up signals. No real belt was read to choose them.

**The refusal rule.** The reference refuses a minute for one of these reasons. The result counts each one.

- `absent-samples`: a sample is absent in one belt.
- `belt-ends`: the belt stops in the minute.
- `flat-belt`: the belt does not move.
- `peak-at-band-edge`: the largest power is at an end of the band.
- `no-dominant-breath`: the peak holds less than half of the band power.
- `half-rate-power`: there is much power at half of the rate.
- `belts-disagree`: the two belts differ by more than 1 per minute.

A window with fewer than 3 kept minutes has no rate. A record with fewer than 12 kept windows has no
rate. The tool writes no zero and no other number in their place.

## The statistics

The unit is the record. Each record gives one belt rate and one rate from the shipped path.

- The bias is the mean of estimate minus belt. The result also gives the 95 % limits of agreement.
- The error is the mean absolute difference.
- The share within 2 per minute and the share within 3 per minute.
- The rank correlation of Spearman.
- The gain is the error of the best constant minus the error of the metric. The constant of each
  record is the median belt rate of the other records. Sleep breathing varies little between people,
  so a fixed number has a small error. A metric that does not beat it gives no information.

Each 95 % interval comes from 2,000 bootstrap draws of records with the seed 20261219.

## The gates

Each gate applies to each metric on its primary set.

| gate | floor |
|---|---|
| A: the metric answers | at least 80 % of the records that have a belt rate |
| B: bias | within 1 per minute |
| W: share within 2 per minute | at least 80 %, and the lower limit of the interval at least 70 % |
| C: gain over the best constant | the lower limit of the interval is more than 0 |
| R: rank correlation | at least 0.6, and the lower limit of the interval at least 0.4 |

These figures are in the result and are not gates:

- `edrResp` on `isleeps`;
- the field `respRate` of ECGDex on both sets;
- the differences in single windows of 300 s.

The window rate of ECGDex is the peak of the heart-rate spectrum. It is not the amplitude rate that
`edrResp` gives. It is also the partner of `rraccRate` on the card "RRacc–EDR agreement". The window
figures thus show how good that partner is.

## The grade rule

The rule applies to each metric alone.

- **All gates met:** the result proposes `emerging`. It does not propose `validated`.
- **Gate C missed:** the result proposes `heuristic`, because a constant is as good.
- **Gate C met and a different gate missed:** the result proposes `experimental`.
- **Under 60 scored records:** `UNDERPOWERED`. No proposal.
- **The belts give a rate on under half of the records:** `UNKNOWN`. The reference failed. No proposal.
- **A partial set:** `UNKNOWN`, also when each gate is met.
- **A set whose files change during the run:** `UNKNOWN`.

This study changes no code, no threshold and no grade. A grade change is a different pull request.

## The order of the read

1. The author stamps this text and pushes it with its stamps.
2. `--smoke N` can show time and counts. It shows no rate and no error.
3. One run reads both sets. The result holds its output as it fell.

The tool refuses a run on data when the text or one of the two RFC 3161 stamps is absent.

## Limits

- The ECG is from a clinic, and the pulse wave is from a finger clip. Neither is from our devices.
  A pass thus supports `emerging` only.
- The belts and the heart signal come from one recorder, so they have one clock.
- Two belts can be wrong together. The limit on half-rate power finds one such fault, not each one.
- The reference refuses minutes with irregular breathing. The result is thus about steady breathing.
  It says nothing about breathing in an apnoea.
- The record rate is a median of a night. The result makes no claim about a single minute.
- Most patients in both sets came to a sleep laboratory. They are not a sample of healthy users.

## Deviations

A change after the stamp is a new file, `2026-12-19-breathing-rate-study.note-N.md`, with its own
stamps, written before the result. This text does not change.
