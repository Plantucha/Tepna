<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Pre-statement: a run rule for the AF screen of ECGDex

**State:** final before the read. Tern accepted the plan (#29815) and the tool (#29823). The run needs the GO of Kestrel after the stamp. Nobody opened a set for this plan before the stamp, except to make a hash and to copy the ages.

## 1. The question

The AF screen of ECGDex counts the flagged windows of a record. It does not ask if they stand together. Does the screen give fewer false alarms when only runs of flagged windows count? How many true alarms does that cost?

The cost is certain in kind. **A run rule can miss short episodes of fibrillation.** So each result shows the lost true alarms beside the removed false alarms.

## 2. The code under test

The code is the code of `579d202bf2` on `main`. The study edits none of it.

| file | SHA-256 |
|---|---|
| `ecgdex-morph.js` | `e18b22b215e456d5e1ee3a708a8a3702565878e2068110a25e143dfb2832a9f7` |
| `ecgdex-dsp.js` | `8d2d06fdbb1e7c58688ebb01dce83175e17dd1f7999f49e516fc9b1b716ab4d4` |

**Two words.** An **alarm** is the answer `possible-af`, and no other answer. So `occasional-irregular` is no alarm, and it is not in gate R1. A **true alarm** is an alarm in an `afdb` record that has any fibrillation in its labels. A **false alarm** is an alarm in half A.

**The base** is the shipped screen. Each window has 32 beat intervals. A window has a flag when its features, as means over five neighbour windows, pass the frozen limits of `AF_RULE`. The share is the flagged windows over the scored windows. From 30 % the record reads `possible-af`, and from 8 % it reads `occasional-irregular`.

**The candidate** is the base with one change:

1. A run is a row of neighbour windows that are all scored and all flagged.
2. A window with no flag, with a dropout or with too few usable beats ends the run.
3. A flagged window counts only in a run of **6 or more** windows.
4. The share is the counted windows over the scored windows, rounded to one decimal as in the base. The limits of 30 % and 8 % stay. They read the share with its one decimal.
5. A record with no 6 scored windows in a row cannot show a run. Its share is `null` with the reason `no-stretch-of-6`, and it reads `insufficient`.

The candidate share is never larger than the base share. So the candidate can remove an alarm, and it can add none. The tool checks this for each record.

## 3. Why 6, and why no fit

The features of a window are means over five windows. So one odd window can put a flag on five windows in a row. **Six is the smallest run that one odd window cannot make.** This follows from the code, and I looked at no data for it.

Six windows are 192 intervals. That is 3.2 minutes at 60 beats per minute, and 1.6 minutes at 120.

- The study fits nothing and chooses nothing. The one candidate has N = 6.
- A table shows N from 2 to 12 as a description. No N of that table replaces 6 after the read.

Busit 0.3 has an answer `short-episode` for 5 or more marked windows in a row. That rule adds an answer, and its windows have 64 beats. So it is no source for the number here.

## 4. The sets

Each set has an open licence, is on our disk and was read before. No closed set is in this plan.

| set | records | people | role | licence |
|---|---|---|---|---|
| Autonomic Aging 1.0.0, half A | 560 | 560 | false alarms, in people with no known fibrillation | ODbL 1.0 |
| `afdb` 1.0.0 | 23 with a signal, of 25 | 23 | true alarms and episodes | ODC-By 1.0 |
| **together** | **583** | **583** | | |

For `afdb` I take one person for each record.

**The 23 records of `afdb`.** In 11 of them, fibrillation fills 30 % or more of the time. In the other 12 it fills less.

These counts come from the class table of the first AF study. Its arm R2 has 6 such records, and that arm holds no `afdb` record. So 17 less 6 gives 11. The tool counts them again and prints the count.

**Half A opens for this one run, and only by the GO of Kestrel.** Half B stays shut. No half is fresh for false alarms. The Busit study of 2026-12-19 read all 1,121 people with the same window rule, and it counted 68 alarms.

**What is known before the read:**

- Busit 0.1.1 holds the same window rule. It gave 35 alarms in the 560 people of half A (#17699). Its beat finder is not that of ECGDex, so the base count here can differ.
- The makers of `AF_RULE` chose its limits with `afdb` in view. So the base looks too good there. The loss from base to candidate has no such fit, because nobody chose N on these sets.
- I have seen no run length and no window list of these sets.

**What stays closed:**

- half B of Autonomic Aging, and half C of `cinc2017`;
- `mitdb`, which only plan 26 of Osprey can open;
- LTAFDB, CPSC2021, SHDB-AF, Fantasia and BUT QDB;
- `mimic-perform-af` and `simultaneous-measurements`;
- the POPANE studies 1, 4, 5, 6 and 7.

No download is part of this plan.

## 5. How the tool reads

1. The new tool is `tools/af-run-rule-study.mjs`. It imports the helpers of `tools/af-screen-rhythm-study.mjs` and changes no byte of that file. The beat types come from the shipped call itself. The capture of that file types the beats a second time, without the newer type floor.
2. It runs the shipped path from signal to screen. Then it takes the windows from the shipped function `afWindows`. It holds no limit of `AF_RULE`.
3. **Check of the base:** the share from the windows must equal the share that the path published. One record that fails makes the study `UNKNOWN`.
4. For `afdb` it reads signal 1.
5. For half A it reads lead II at 1000 Hz. It filters at 100 Hz and keeps each fourth sample, as the false-alarm study did. It reads the longest stretch with no absent sample.
6. A window is a fibrillation window when its full span has the label `(AFIB`. Flutter, mixed and unlabelled windows have their own counts and enter no gate.
7. The length of an episode is the number of scored windows that lie fully inside it.
8. A record that the tool cannot read stays in the list with its reason. It never counts as a removed alarm.

## 6. The gates

| gate | what it measures | limit |
|---|---|---|
| R1, benefit | share of the base alarms of half A that the candidate removes | the exact one-sided 95 % lower limit is one third or more |
| R2, cost for records | records with 30 % or more fibrillation that read `possible-af` in the base and not in the candidate | 0 |
| R3, cost for windows | share of fibrillation windows with a flag, base minus candidate | 5 points or less, and the 95 % upper limit is 10 points or less |

- **R1 in numbers:** with 35 base alarms, the candidate must remove 17 or more. With 25 it must remove 13.
- An alarm that turns into `insufficient` is not a removed alarm in R1. It is a lost alarm in R2.
- **R2 is a weak gate.** The base can find 11 records at most. With 0 lost of 11, the true loss can still be up to 23.8 %. That is the one-sided 95 % limit.
- When the base finds fewer records, the limit is wider: 31.2 % for 8 records. The result prints the limit for the true count.
- So a `PASS` of R2 does not show that the loss is small. R3 carries most of the weight on the cost side.
- R3 is one share over all windows of all records. The mean of the shares of the records stands beside it. A long record can hide a loss in a short one.
- The interval of R3 is a bootstrap over records, with 2,000 draws and a fixed seed. The limit is the upper end of the two-sided 95 % interval. That is the stricter choice.

| status | rule |
|---|---|
| `PASS` | R1, R2 and R3 are all met |
| `FAIL` | the study ran, and one gate or more is missed |
| `UNDERPOWERED` | the base gives fewer than 20 alarms in half A, or it finds fewer than 8 of the 11 records. Then the sets cannot show a benefit or a cost |
| `UNKNOWN` | a hash differs, the check of the base fails, or more than 1 % of the records are unread |

## 7. What the result prints

**The cost and the benefit stand in one table.** It has the false alarms and the true alarms, before and after. Beside them stand the removed count and the lost count.

These figures have no gate:

1. **Episodes by length:** 1 to 5, 6 to 11, 12 to 23, and 24 or more windows. Each line has the count of all episodes. It also has the count that the base finds and the count that the candidate finds. An episode is found when one window inside it counts.
2. Episodes with no scored window inside have their own count. The screen cannot see them.
3. The full table of answers, base against candidate, for each set. It shows how many alarms turn into `occasional-irregular`.
4. The candidate alarms in half A against the limit that the owner set. The exact 95 % upper limit must be 2 % or less. For 560 people, that permits 5 alarms.
5. The alarms in the age groups under 60 years and from 60 years.
6. The number of runs that end at a dropout or at a window with too few beats.
7. The table for N from 2 to 12.
8. The lost alarms in the `afdb` records with less than 30 % fibrillation, on their own line. No gate sees these records. Each text about a `PASS` gives this count.

**The result prints no RMSSD, no heart rate and no spread of the intervals.** That keeps half A fresh for a study of RMSSD against age. The tool writes none of them to a file either.

## 8. What I expect

- One odd window, extra beats and short bursts of noise lose their alarm.
- A large breathing swing in a young person can last for minutes. Its flags stand together, so the candidate keeps that alarm. **A miss of R1 is thus a likely outcome.**
- Most episodes under 6 windows are lost. The five-window mean can save some, because it spreads the flags.
- Extra-beat labels inside fibrillation can take the flag from a window. That breaks a long episode into short runs and raises R3.

## 9. What each outcome permits

- **`PASS`:** after a new GO, one PR puts the candidate into ECGDex. The page then shows the longest run and the number of flagged windows that did not count. It says that the screen can miss short episodes. The grade stays `experimental`, because each set was read before.
- **`FAIL`:** the screen stays as it is. No other N comes from these sets.
- **`UNDERPOWERED` or `UNKNOWN`:** nothing changes, and the reason goes on the board.
- A higher grade needs one read of a set that nobody opened. That is a new plan, and it needs the word of the owner.

## 10. Limits

- Half A has recordings of about 19 minutes, awake and at rest. It says little about a full night. In a full night, 30 % of the windows is far more than 6.
- Nobody checked the people of half A for fibrillation in this read. An alarm there can be true.
- `afdb` has clinical records, and not records of a chest strap.
- No set here has many extra beats and no fibrillation. So the study does not show what the candidate does with such alarms.
- The first AF study kept its rates inside the repository. The figures of this study have the same limit until the owner says otherwise.

## 11. The order of the work

1. Tern reads this plan.
2. I write the tool with made-up input only. Its self-test has one odd window, a run of 5 and a run of 6.
   It also has a run that a dropout cuts, and a record with no 6 scored windows.
3. Tern reads the tool. The plan then gets the hash of the tool, of each set and of the list of half A.
4. The plan gets its stamp. Kestrel gives the GO.
5. One run. The result file gets its own stamp, whatever it says.

## 12. The hashes and the run

| what | SHA-256 |
|---|---|
| `tools/af-run-rule-study.mjs`, commit `61b9d1be67` | `faab97648612f10030af8749ef95f56ea5b7c645f5a9c4fd2d2bc75cbe693f38` |
| list of half A, 1,120 files, 560 records | `9002f03220b3b3174da037cc5736ea27e38dda0393b9b761af6f51046ad3f8f5` |
| list of `afdb`, 100 files, 23 records with a signal | `769e7b7eb3cafd574dcb73e932dcbb78913f3e8abad10c0ed5972ffa0ec6b66f` |
| age table of half A, columns `ID` and `Age_group` | `59d466e5cfd0cc5adec0af200c86d569dac7a4153ad95b7c452582f26a114a28` |

The age table has the 560 people of half A. In it, 545 have an age group, and 15 have none. All 100 files of `afdb` agree with the hash list of the publisher. The tool holds the hash of each module that it reads a signal with.

The run is one command, in a checkout where the tool has the hash of the table:

```sh
node tools/af-run-rule-study.mjs --json \
  --half-a /srv/data/busit-design4/half-a \
  --half-a-list /srv/data/busit-design4/half-a.sha256 --half-a-list-sha 9002f03220b3b3174da037cc5736ea27e38dda0393b9b761af6f51046ad3f8f5 \
  --afdb /srv/data/busit-dev/afdb \
  --afdb-list /srv/data/wt/swf-keep/afrun/afdb.sha256 --afdb-list-sha 769e7b7eb3cafd574dcb73e932dcbb78913f3e8abad10c0ed5972ffa0ec6b66f \
  --ages /srv/data/wt/swf-keep/afrun/half-a-ages.csv --ages-sha 59d466e5cfd0cc5adec0af200c86d569dac7a4153ad95b7c452582f26a114a28
```
