<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Result 2: a run rule in the AF screen of ECGDex, after the repair of the tool

- **Pre-statement:** `pre-statements/2026-12-28-af-run-rule-study-2.md`, stamped 2026-12-28 16:53:33 UTC, SHA-256 `1981e31a1433c456b628261fce231f81ff4e24681cb31d11a60a703b71f3986d`.
- **The read:** one run, 2026-12-28 16:55:09 to 17:11:02 UTC, at commit `dc54ad73d8`.
- **Output of the tool:** SHA-256 `103c030c017553aeb047b34eda84f496e1689ee93063962953175b6ee636279d`.

## The answer

**Status: `FAIL`. The candidate rule does not go into ECGDex, and the screen stays as it is.** The rule
misses gate R1. It removes 2 of 36 false alarms, and the plan asks for a lower limit of 33.3 %.

The tool read all 583 records. This run was not blind: the figures of 327 records were known before
it, and the plan expected `FAIL`.

## The gates

| gate | figure | limit | result |
|---|---|---|---|
| R1, benefit | 2 of 36 false alarms removed, lower limit 1.0 % | 33.3 % or more | **missed** |
| R2, cost for records | 0 of 10 records lost, upper limit 25.9 % | 0 lost | met |
| R3, cost for windows | 713 of 15,328 windows, 4.7 points, upper limit 7.5 | 5 points, upper limit 10 | met |

The mean over the records of R3 is 9.5 points. R2 and R3 have no new record, so this run adds no
evidence to them.

| | checked | excluded | eligible |
|---|---|---|---|
| half A | 560 | 0 | 560 |
| `afdb` | 23 | 0 | 23 |

## The check of the known records

I compared the two outputs. **Each figure of the known records is the same as in the first run:** the
alarm table of `afdb` with its three classes, R2, R3, the table of episodes, and the line of half A by
lead II. So the word `FAIL` of the tool holds.

## Half A by channel rule

| channel by | records | base alarms | candidate alarms | removed | turned into `insufficient` |
|---|---|---|---|---|---|
| lead II | 304 | 22 | 16 | 2 | 4 |
| ECG in the name | 256 | 14 | 14 | 0 | 0 |

The 256 records gave 14 new alarms. The rule removed none of them. No gate reads this split. A
difference between the two lines can come from the people, and not from the lead.

## The answers, base against candidate

Each line is one answer of the base. The columns are the answers of the candidate on the same records.

| set | base | `possible-af` | `occasional-irregular` | `no-af` | `insufficient` |
|---|---|---|---|---|---|
| half A | `possible-af` | 30 | 0 | 2 | 4 |
| half A | `occasional-irregular` | 0 | 3 | 10 | 0 |
| half A | `no-af` | 0 | 0 | 501 | 1 |
| half A | `insufficient` | 0 | 0 | 0 | 9 |
| `afdb` | `possible-af` | 10 | 0 | 0 | 0 |
| `afdb` | `occasional-irregular` | 0 | 3 | 1 | 0 |
| `afdb` | `no-af` | 0 | 0 | 9 | 0 |
| `afdb` | `insufficient` | 0 | 0 | 0 | 0 |

## The other figures of the plan

- **Lost alarms in half A:** 6 of 36. Of these, 4 turned into `insufficient`, and R1 does not count them.
- **Records of `afdb` under 30 % fibrillation:** 0 of 0 alarms lost, over 12 records.
- **The limit of the owner:** 30 candidate alarms in 560 people of half A. The limit permits 5. **The
  candidate is over this limit.**
- **Age groups:** under 60 years, 32 alarms in the base and 26 in the candidate, over 498 people. From
  60 years, 3 and 3, over 47 people. With no age group, 1 and 1, over 15 people.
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

| N | false alarms in the 560 records | records found, of 11 | windows that count in `afdb` |
|---|---|---|---|
| 2 | 33 | 10 | 11,616 |
| 3 | 31 | 10 | 11,473 |
| 4 | 31 | 10 | 11,379 |
| 5 | 30 | 10 | 11,277 |
| 6 | 30 | 10 | 11,040 |
| 7 | 28 | 10 | 10,891 |
| 8 | 28 | 10 | 10,724 |
| 9 | 27 | 10 | 10,596 |
| 10 | 24 | 10 | 10,489 |
| 11 | 24 | 10 | 10,359 |
| 12 | 21 | 10 | 10,259 |

This table changes no N. No other N comes from these sets.

## Limits

- Half A has recordings at rest, awake, of about 19 minutes.
- Nobody checked the people of half A for fibrillation in this read. An alarm there can be a true one.
- A channel with the name `ECG` does not say which lead it is.
- R2 and R3 stand on the 23 records of `afdb`, and its people have fibrillation.
- Nobody runs this tool on these sets again. Half B and `mitdb` stayed shut.
- No page and no other text gives these figures until the owner says otherwise.
