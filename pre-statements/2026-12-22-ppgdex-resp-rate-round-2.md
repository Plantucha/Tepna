<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Pre-statement: a second breathing rate for PpgDex, round 2 against the same two belts

- **Status of this text:** the coordinator reviewed the draft on 2026-12-22 and accepted it with no change. The draft had the SHA-256 `5e4f2b2b6a3a51b1c252dbd5a922883db332af416c0558325b26f9468a91aebb`. Only this line differs from the draft. No fit and no score ran before the stamp.
- **Round 1:** `pre-statements/2026-12-19-breathing-rate-study.md` and its result. There `respRate` of PpgDex missed gate B and gate W on `isleeps`.
- **Written:** 2026-12-22. The sources are the code of `ppgdex-dsp.js`, the tool of round 1 and the result file of round 1. The author opened no file of a set.
- **Author:** the fleet session Lark, an AI session, for the owner.
- **Result file:** `pre-statements/2026-12-22-ppgdex-resp-rate-round-2.result.md`.

## The question

Is the median of the epoch rates of PpgDex a better record rate than the rate that PpgDex ships today?

## Why the shipped rate can be wrong, from the code only

The shipped record rate is `freq.respRate`. `PPGDSP.analyze` computes one spectrum of the pulse intervals of the full record. The rate is the frequency with the largest value from 0.15 to 0.4 Hz.

1. The spectrum has steps of 0.002 Hz. A record of 8 hours resolves 0.00003 Hz. Thus each step reads one narrow line of the full night. Breathing does not keep its phase for a night. Each value is then almost noise around the local power.
2. The largest of 125 noise values is not the centre of the breathing power. The power of the pulse intervals rises to the low end of the band. A noise maximum thus falls more often at the low end.
3. Round 1 measured a bias of −1.19 per minute. This agrees with item 2. It does not prove it.

An epoch of 300 s resolves 0.0033 Hz, which is larger than the step. The spectrum of an epoch thus shows its peak.

## The estimator under test

**`respRateEpochMedian`:** the median of `epochs[].respRate` over the epochs of the record that have a rate. A record with fewer than 12 such epochs has no rate, with the reason `under-12-epochs-with-a-rate`.

- It has no constant that this study fits. The 12 is the floor that the reference of round 1 uses for its windows.
- The epoch rates come from the shipped path with no change. The study edits no line of `ppgdex-dsp.js`.
- The band of the epoch rate stays 0.15 to 0.4 Hz, which is 9 to 24 per minute.

The scoring tool computes the median from the output of `PPGDSP.analyze`. That is the only new computation.

## Code and data

| item | value |
|---|---|
| `ppgdex-dsp.js` | commit `8d04e465c` of `main`, SHA-256 `dd810fb1e7f54f89e11d8d2cfd022899860e25e63244bc1e34afed27b7c20291` |
| scoring tool of round 1 | `tools/breathing-rate-study.mjs`, SHA-256 `6f475c91c29c2a898f92221749fbf71ced39ff8dc25d509320beb40dd618b336` |
| scoring tool of round 2 | the tool of round 1 with one new field and the lines below. The author posts its hash before the run. |
| set | `isleeps`, version 2, the 90 records with two belts, digest `84fc64ca3ef2686284b3f31bd96aeb870615ce03aa8d825ffa24ff1ac54f2a00` |

`ppgdex-dsp.js` changed after round 1. The run thus scores the shipped rate again on the same code, as the partner of the comparison. Round 2 reads `isleeps` only. It opens no new set, no closed set and no private night.

The reference, the statistics, the seed 20261219 and the 2,000 bootstrap draws are those of round 1 with no change.

## The lines

The unit is the record. The lines apply to `respRateEpochMedian` on `isleeps`.

| line | floor |
|---|---|
| A: the estimator answers | at least 80 % of the records that have a belt rate |
| B: bias | within 1 per minute |
| W: share within 2 per minute | at least 80 %, and the lower limit of the interval at least 70 % |
| C: gain over the best constant | the lower limit of the interval is more than 0 |
| R: rank correlation | at least 0.6, and the lower limit of the interval at least 0.4 |
| D: better than the shipped rate | see below; the lower limit of the interval is more than 0 |

Lines A, B, W, C and R are the gates of round 1 with the same floors.

**Line D.** The records are those with a belt rate and the two estimates. For each one, d is the absolute error of the shipped rate minus that of the new rate. The figure is the mean of d. Its 95 % interval comes from 2,000 bootstrap draws of records.

A record where one of the two has no rate is not in the mean. The result gives the count of such records for each of the two.

## The status

- **PASS:** all six lines are met.
- **FAIL:** the estimator misses one line or more. A fail closes the round.
- **UNDERPOWERED:** fewer than 60 records have a belt rate and the new rate.
- **UNKNOWN:** the digest of the set or a hash of the code differs. Also UNKNOWN: a file changes during the run. Also UNKNOWN: the belts give a rate on under half of the records.

A different estimator after this text is a new idea. It needs a new pre-statement with new lines.

## Figures without a line

- The same six figures for the shipped rate on the code of this run.
- The mean absolute difference, the share within 3 and the 95 % limits of agreement of the new rate.
- The count of epochs with a rate for each record: the least, the median and the largest.
- The share of records where the new rate is at 9 or at 24 per minute. These are the two ends of the band.

## What we know before the read

- The result of round 1 is public, and the author read it. It gives the shipped rate on these 81 records: bias −1.19, share within 2 of 79.0 %, mean absolute difference 1.72.
- Round 1 also gives the epoch rates of PpgDex in windows that have a belt rate. The median record has an absolute difference of 0.76 and a bias of −0.30. This figure made the idea probable. It is from the same records.
- That figure does not decide the result. The median of this study uses each epoch of the night. Round 1 compared only the windows where the belts gave a rate, and the belts refused almost half of them.
- **Expectation of the author:** lines B and D are met. Line W is not sure, because the interval of 81 records is wide.

## Limits

- **The set is not new.** The idea came after a result on the same 81 records. A pass is weaker evidence than a pass on a new set. It supports a code change. It supports no grade above the grade that round 1 proposed.
- The estimator cannot give a rate below 9 or above 24 per minute.
- The limits of round 1 apply. The pulse wave is from a finger clip of a clinic, and the patients had a stroke. The reference is steady breathing only, with one rate for a night.
- This study changes no code and no grade. A pass proposes a change of `freq.respRate` in a different pull request.

## The order

1. The coordinator reviews this text. The author then stamps it and pushes it with its stamps.
2. The author changes the tool and posts its hash. `--smoke N` can show time and counts. It shows no rate and no error.
3. One run reads `isleeps`: one process, `nice -n 19`, less than 8 GB. The result holds the output as it fell.

## Deviations

A change after the stamp is a new file, `2026-12-22-ppgdex-resp-rate-round-2.note-N.md`, with its own stamps, written before the result. This text does not change.
