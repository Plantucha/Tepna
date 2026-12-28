<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Result: a run rule in the AF screen of ECGDex

- **Pre-statement:** `pre-statements/2026-12-27-af-run-rule-study.md`, stamped 2026-12-28 02:06:42 UTC.
- **The read:** one run, 2026-12-28 02:08:39 to 02:24:17 UTC, at commit `7f5a1ef74d`.
- **Output of the tool:** SHA-256 `2804856c2199860e48410f5957c8b60f1f2a1a60efa5b3057ef9689620c5c9ef`.

## The answer

**Status: `UNKNOWN`. The screen stays as it is.** The tool read 327 of the 583 records. The plan
gives `UNKNOWN` when more than 1 % of the records are unread.

## The fault

**The fault is in the tool, and I made it.** The tool takes only a channel with the name of lead II.
In 256 records of half A, no channel has that name. The tool left each of them out with that reason.

The first false-alarm study had a second rule. When no channel has the name of lead II, it takes the
first channel with ECG in its name. Its note 1 says that 500 records of the full set have one channel
with the name `ECG`. My plan and my tool did not carry that rule. The made-up records of the
self-test all had a lead II, so no test showed the gap. The headers stayed closed after the run, so
the name of the channel in these 256 records comes from that note.

A fault of the tool ends the run. No second run followed.

## The gates, on the records that the tool read

These figures decide nothing, because the status is `UNKNOWN`.

| gate | figure | limit | on these records |
|---|---|---|---|
| R1, benefit | 2 of 22 false alarms removed, lower limit 1.6 % | 33.3 % or more | missed |
| R2, cost for records | 0 of 10 records lost, upper limit 25.9 % | 0 lost | met |
| R3, cost for windows | 713 of 15,328 windows, 4.7 points, upper limit 7.5 | 5 points, upper limit 10 | met |

The mean over the records of R3 is 9.5 points.

| | checked | excluded | eligible |
|---|---|---|---|
| half A | 304 | 256 | 560 |
| `afdb` | 23 | 0 | 23 |

## The other figures of the plan

- **Lost alarms in half A:** 6 of 22. Of these, 4 turned into `insufficient`, and R1 does not count them.
- **Records of `afdb` under 30 % fibrillation:** 0 of 0 alarms lost, over 12 records.
- **The limit of the owner:** 16 candidate alarms in 304 people of half A. For all 560 people, the
  limit permits 5. **The candidate is over this limit, whatever the 256 records say.**
- **Age groups:** under 60 years, 19 alarms in the base and 13 in the candidate, over 261 people. From
  60 years, 2 and 2, over 29 people. With no age group, 1 and 1, over 14 people.
- **No stretch of 6 scored windows:** 5 records of half A and 0 of `afdb`.

| episodes of `afdb`, by scored windows | all | base finds | candidate finds |
|---|---|---|---|
| 1 to 5 | 112 | 43 | 9 |
| 6 to 11 | 32 | 28 | 11 |
| 12 to 23 | 33 | 31 | 23 |
| 24 or more | 52 | 52 | 50 |

A further 62 episodes have no scored window inside.

- **Runs that end early:** 27 in half A and 70 in `afdb` end at a window with too few beats. At a
  dropout, 0 and 1 end.

| N | false alarms in the 304 records | records found, of 11 | windows that count in `afdb` |
|---|---|---|---|
| 2 | 19 | 10 | 11,616 |
| 3 | 17 | 10 | 11,473 |
| 4 | 17 | 10 | 11,379 |
| 5 | 16 | 10 | 11,277 |
| 6 | 16 | 10 | 11,040 |
| 7 | 15 | 10 | 10,891 |
| 8 | 15 | 10 | 10,724 |
| 9 | 15 | 10 | 10,596 |
| 10 | 13 | 10 | 10,489 |
| 11 | 13 | 10 | 10,359 |
| 12 | 12 | 10 | 10,259 |

This table changes no N. No other N comes from these sets.

## What a second read could change

This part came after the figures, so it is not part of the plan.

The base gave 22 alarms in 304 records. At that rate, the 256 records hold about 18 more. With 18 more,
the candidate must remove 17 of them to meet R1. It removed 2 of the first 22. A pass is not
impossible, but it is not likely.

A second read is not blind, because these figures are known now. **I do not ask for one.**

## Limits

- Half A has recordings at rest, awake, of about 19 minutes.
- Nobody checked the people of half A for fibrillation in this read.
- The records with one ECG channel are absent here. They can differ from the other records.
- The figures of this study stay inside the repository until the owner says otherwise.
