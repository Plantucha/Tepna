# Pre-statement: the GlucoDex cards against iglu on one open CGM set (Sladit)

**The stamped text.** Nobody edits this file after its stamp. A correction is a new file, `2026-12-25-sladit-cgm-agreement.note-N.md`, with its own stamps. No run starts before the GO of the coordinator.

Written: 2026-12-25. No glucose file of the set was open before the stamp. Tern accepted the text and the tool in board #25666. Sources of the rulings: board #25055 section 5, #25259 section 2, #25275 section 2, #25469, #25471.

## 1 · The question

Does GlucoDex give the same number as iglu for each card that both compute, on the same open record?
A record is one calendar day of one person. Section 3 gives the rule.

## 2 · What does not change

GlucoDex is `origin/main` at one commit. The stamp names the commit. No code changes between the stamp and the read.
iglu is version 4.2.2 from CRAN, with R 4.5.3, in `/srv/data/sladit-r/env` on the rig. The stamp names both. iglu runs as a separate program. No line of it goes into a bundle or into the repository.

## 3 · The set and the record

- One set: BIG IDEAs (PhysioNet `big-ideas-glycemic-wearable`, version 1.1.3, DOI 10.13026/aw6y-fc44), 16 people with high-normal glucose, Dexcom G6, one reading each 5 min. Licence: Open Data Commons Attribution License v1.0. The report carries its attribution notice.
- The study reads the 16 `Dexcom_NNN.csv` files only. They are in `/srv/data/sladit-bigideas` on the rig, each checked against the SHA-256 list of the publisher.
- A record is one calendar day of one person, by the stamps of the file itself. The tool writes each day as its own file, and both tools read that file.
- A day is eligible when it has 202 or more readings, which is 70 % of 288. The count is of the raw values of the file, before GlucoDex removes any. A shorter day is counted and not read.
- The report gives the count of eligible days on which GlucoDex kept fewer than 202 values.
- Each day file starts a new record for GlucoDex. Its rule for a suspect opening can thus remove the first hour of a day that starts low at midnight. The report counts those days.
- The reason for the day as the record: the set has 16 people, so a status for each person-file is not possible (section 4 needs 100 records). Each day is a different input to the same two formulas.
- The limit of this choice: the days of one person are not independent, and all days have one sensor, one cadence and one unit. The report gives each count for days and for people. A card that fails on the days of one person only is reported as such.
- The tool reads the unit from the header of each file. It refuses a file with no unit.

## 4 · Class A: exact formula, one status for each card

| Card | Margin |
|---|---|
| Mean | 1 mg/dL |
| SD | 1 mg/dL |
| CV | 0.5 points |
| GMI | 0.1 |
| Each of the five time-in-range shares | 1 point |
| LBGI, HBGI, J-index | 5 % or 0.1 units, the larger |
| GRI | 1 point |

- The population of a card is the eligible days of the 16 people.
- PASS: 100 or more checked records, and 99 % or more of them are inside the margin.
- FAIL: 100 or more checked records, and fewer than 99 % of them are inside the margin.
- UNDERPOWERED: fewer than 100 checked records. The card gets no PASS and no FAIL.
- The study gives no status for the set of cards. The pooled share of pairs (record, card) inside the margin is a description.
- The report gives, for each card: eligible, checked, excluded and inside the margin, for days and for people. Checked plus excluded is eligible.
- Each status gives its days and its people side by side. Many days of 16 people are not independent.
- If the set has fewer than 100 eligible days, each card is UNDERPOWERED and the study is a description.

## 5 · Class B: more than one published definition, no status

MAGE, CONGA, ADRR, GVP, MAG, the area below 70 and the area above 180, each on one day.
MODD compares one day with the next, so its record is the file of one person: 16 records, a description only.
The report for each card: bias, limits of agreement and rank correlation.
A difference is a finding about the definition. It is not a FAIL.
If iglu has no function for the quantity of an area card, that card leaves the study and the report says so.

## 6 · The edges

- A reading equal to 70 mg/dL is in range. A reading equal to 180 mg/dL is in range. Below is under 70 and under 54. Above is over 180 and over 250.
- iglu gets the same cuts as explicit arguments where a function takes them. `gri` takes no cuts. Its manual gives 54, 70, 180 and 250.
- `below_percent` of iglu uses `gl < target`.
- A test on the installed iglu 4.2.2 closed the question of the signs (Tern, board #25565).
- The test has eight made-up days. Each day has 252 cells of 100 mg/dL and 36 cells of one value.
- The eight values are 53, 54, 69, 70, 180, 181, 250 and 251.
- On each day the five shares and GRI of iglu are equal to those of GlucoDex.
- Each sign agrees with the first line of this section.
- The selftest of the tool holds the eight days. The test shows the signs at whole numbers in mg/dL only.
- The report counts the readings equal to 54, 70, 180 and 250 in each record.

## 7 · The cleaning rule

GlucoDex removes warm-up and holds out compression lows. iglu does not. Both tools run on the cells that GlucoDex kept, because the question is the formula.

GlucoDex fills a short gap. The kept cells include these filled cells, so iglu reads them too. On a made-up day with 12 single absent cells, GlucoDex filled all 12, and iglu read 288 cells. The report counts the filled cells.

The report also gives, with no status:
- the share of cells that GlucoDex removed, for each record and by cause;
- each record that GlucoDex refused, with the reason that GlucoDex gave;
- each card of iglu on the raw record.

A refused record is excluded from each card.

## 8 · The "Low" and "High" cells

GlucoDex counts such a cell in the range shares and in GRI. iglu omits it. The study writes no number in place of such a cell.
A record with one or more such cells is excluded from the status of the five range shares and of GRI, with the reason `censored-cell`. All other cards keep the record.
The report gives the count of these records and their numbers from both tools, with no status.
These records are the ones with the most extreme glucose. So the range shares and GRI have no test at the extremes, and the report says this beside each of those statuses.

## 9 · What is expected

Each card of class A with 100 or more checked records passes. MAGE differs by more than 10 % on some records.
The shares above 180 and above 250 are 0 on most days, so their status says little.

## 10 · What the study cannot show

It does not show that a card is clinically right, and it lifts no grade by itself.
It says nothing about the Stability Score, the dawn rise or the fusion cards.
The set has 16 people with high-normal glucose. So the study has almost no test of a reading above 250 or below 54, of the upper terms of GRI and of a high HBGI.
It has no test of a cadence of 15 min, of a file in mmol/L, or of a second file format.
A status here is about days of 16 people. It is not a status about 100 people.

GlucoDex gives the mean and the SD as whole numbers, and the margin is 1 mg/dL. So the study cannot see a small fault in them, such as `n` in place of `n - 1` in the SD.

## 11 · What no real file tests

One set is sufficient for the stamp (Tern, #25486). ShanghaiT2DM stays closed.
Three points have no real file in this study: a cadence of 15 min, a file in mmol/L, and the "Low" and "High" cells.
The selftest of the tool has a known-answer test for each of them on a made-up file.
The result text says that no real file tested them.

## 12 · What the stamp names

| Item | Value |
|---|---|
| Tool | `tools/sladit-agreement.mjs`, SHA-256 `6907e41ca1da575cbd4f353772df030c9d024421312a12b97185afd3b647272b` |
| Commit that holds the tool and the file under test with these hashes | `22c34ddb9e11fd63a89f7c2547af259ab757f689` |
| File under test | `glucodex-dsp.js`, SHA-256 `d3187f0723048e6f22aa6b47cbf9d6e58595e44cf95fa658e3c440c4c7d13ce4` |
| Reference | iglu 4.2.2 on R 4.5.3 |
| R text of the tool | SHA-256 `e93b70177f9a8090bdabe6b43d42dfe8f35efc1565526b86f83fea03967d9bc6` |

- The command `node tools/sladit-agreement.mjs --stamp --rscript <Rscript>` prints these values.
- The report of the run carries the same values and the SHA-256 of this text.
- The report can name a later commit. The three hashes and the two versions must be equal to this table.
- A report with a different hash or version is not a result of this text.
- Tern read the tool and its selftest before the stamp (board #25565 and #25666).
