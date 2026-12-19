<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Result: how often does Busit give a false alarm?

- **Plan:** `2026-12-19-busit-false-alarm-study.md`, stamped 2026-12-19 15:21:46 GMT (DigiCert) and 15:21:47 GMT (Sectigo).
- **Note 1:** `2026-12-19-busit-false-alarm-study.note-1.md`, stamped 2026-12-19 15:49:52 GMT by both. The two texts are copies of `PLAN.md` and `PLAN.note-1.md`, byte for byte.
- **The word of the owner:** given on 2026-12-19, before the read, with the limit of 2 %. The coordinator relayed it.
- **The read:** one run, from 2026-12-19 16:15:55 UTC to 16:59:11 UTC. The session Kestrel did it. That session holds the sets and did not build the rule.
- **The code:** Busit at tag `v0.1.1`. All seven SHA-256 values that the reader checked were equal to the plan and the note.
- **The output:** SHA-256 `ff2d5ab250292528305b46934f0e1ad436a0a1ad102cc4f9c25972e0253a5ad8`.

## The answer

**Status: FAIL. Busit read `possible-af` for 6.07 % of 1121 people without known atrial fibrillation.**

The exact 95 % interval is 4.74 % to 7.63 %. The one-sided upper limit is 7.37 %, and the plan permitted 2 %. The plan permitted 14 alarms at most, and the count is 68.

The count of 68 holds 67 recordings that read `possible-af`. It also holds one recording that has no signal file in the set. The plan counts such a recording as an alarm.

## The answers in the primary set

| answer | people | share of 1120 |
|---|---|---|
| `possible-af` | 67 | 5.98 % |
| `occasional-irregular` | 40 | 3.57 % |
| `no-af` | 985 | 87.95 % |
| `insufficient` | 28 | 2.50 % |

These are the 1120 recordings with a signal file. The share of people with one of the first two answers is 9.55 %, with an interval of 7.90 % to 11.43 %. Without the `insufficient` recordings, the share of `possible-af` is 6.14 %.

The reason for `insufficient` was no window with 20 usable intervals in 25 recordings. In the other 3, no window had 12 usable interval changes.

## The groups of the plan

| group | people | `possible-af` | share | 95 % interval | upper limit |
|---|---|---|---|---|---|
| Autonomic Aging, under 60 years | 1013 | 60 | 5.92 % | 4.55 to 7.56 | 7.29 % |
| Autonomic Aging, 60 years or more | 82 | 5 | 6.10 % | 2.01 to 13.66 | 12.39 % |
| Autonomic Aging, no stated age | 25 | 2 | 8.00 % | 0.98 to 26.03 | 23.10 % |
| Fantasia, younger | 20 | 1 | 5.00 % | 0.13 to 24.87 | 21.61 % |
| Fantasia, older | 20 | 0 | 0 % | 0 to 16.84 | 13.91 % |

**Short recordings.** In Autonomic Aging, 64 recordings had fewer than 20 scored windows. Of these, 12 read `possible-af`. The middle recording of the set had 34 scored windows.

**BUT QDB.** None of its 18 recordings from 15 people read `possible-af`. One read `occasional-irregular`. The set holds 478.7 hours of daily life.

The flagged share was 0 % in 12 recordings. In the other 6 it was 0.1, 0.1, 0.6, 1.4, 4.4 and 10.5 %. The plan gives no limit for this set, because nobody stated the health of its people.

## The 15 age groups, counts only

Group 1 holds the youngest people, and group 15 the oldest. Groups 10 to 15 are people of 60 years or more.

| group | people | `possible-af` | `occasional-irregular` | `no-af` | `insufficient` |
|---|---|---|---|---|---|
| 1 | 46 | 3 | 4 | 39 | 0 |
| 2 | 422 | 29 | 19 | 367 | 7 |
| 3 | 229 | 19 | 9 | 196 | 5 |
| 4 | 105 | 6 | 4 | 88 | 7 |
| 5 | 43 | 0 | 1 | 41 | 1 |
| 6 | 50 | 3 | 2 | 43 | 2 |
| 7 | 50 | 0 | 0 | 49 | 1 |
| 8 | 50 | 0 | 1 | 48 | 1 |
| 9 | 18 | 0 | 0 | 17 | 1 |
| 10 | 24 | 0 | 0 | 24 | 0 |
| 11 | 19 | 0 | 0 | 19 | 0 |
| 12 | 13 | 0 | 0 | 13 | 0 |
| 13 | 7 | 1 | 0 | 6 | 0 |
| 14 | 12 | 3 | 0 | 8 | 1 |
| 15 | 7 | 1 | 0 | 5 | 1 |

**A later observation, not a result.** The alarms gather at the two ends of the age range. Groups 1 to 4 hold 57 of the 60 alarms under 60 years. Groups 13 to 15 hold all 5 alarms of the older people. The plan did not name this split, so it is only a question for a new study.

## What I expected

The plan named a FAIL as a possible outcome. It expected false alarms mostly in young people with a large swing of the heart rate with each breath. The result does not test that cause, because the read measured no breath. The two shares, under 60 years and from 60 years, are almost equal. The older group is small, so its interval is wide.

## The state of the files

No file changed during the read. The digests below cover the bytes of each header and each signal file.

| set | records | SHA-256 of the set |
|---|---|---|
| Autonomic Aging | 1121 | `f7b758c2d86a05df3507ebc0fe798f60088c9967548bba0f5b7535d779672fd1` |
| Fantasia | 40 | `efe91e9e688a49b2a70dd8f2ba46218e9e4e3a0aa5b29891aa74d7cf2a5ef423` |
| BUT QDB | 18 | `6d5cadc812616fbd1d95fb4b5852c384f9b5b60c91944cd0bc0eebea9f5d5fa2` |

In Autonomic Aging, 40 recordings have absent samples. Fantasia has 8 such recordings. For these, the tool used the longest stretch without an absent sample.

## What this result means

- An alarm of Busit on a short recording at rest is weak evidence. In a group where fibrillation is rare, most alarms are false.
- An alarm here can be true, because a person can have fibrillation that nobody found. The share is thus an upper figure for the false alarms.
- The share does not transfer to a night. A night has many more windows than these recordings.
- The result says nothing about how well Busit finds fibrillation.

## What follows

- The public texts that call the false-alarm rate "not measured" are out of date. A change of the ECGDex text is a different pull request. A change of the Busit texts waits for the owner.
- The three sets are spent for Busit. A repair of the rule needs other sets for its fit, and a new blind set for its test.
- The scoring tool `fa-study.mjs` is not in this repository. The plan and the note give its SHA-256.

The limits of the plan apply without a change. This result changes no code.
