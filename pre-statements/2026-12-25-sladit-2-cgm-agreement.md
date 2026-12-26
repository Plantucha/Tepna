# Pre-statement: the GlucoDex cards against iglu on a second open CGM set (Sladit 2, ShanghaiT2DM)

**The stamped text.** The name of the study is Sladit 2 (coordinator, board #26114). Nobody edits this file after its stamp. A correction is a new file, `2026-12-25-sladit-2-cgm-agreement.note-N.md`, with its own stamps.

No run starts before the GO of the coordinator.

Written: 2026-12-25 by Grebe. I opened no table of the set. The facts about the format come from one probe, which Tern read before it ran (board #25907 and #25914). The probe printed counts, header texts and cell types. It printed no value of a day and no file name.

Sources of the rulings: board #25471, #25660, #25780 part 5, #25794, #25802, #25888, #25889 and #25914. The first study is `pre-statements/2026-12-25-sladit-cgm-agreement.md`, with its result and its note 1.

## 1 · The question

Does GlucoDex give the same number as iglu for each card that both compute, on days that hold low and high glucose?
A record is one calendar day of one person. Section 4 gives the rule.

## 2 · What does not change

GlucoDex is `origin/main` at one commit. The stamp names the commit. No code changes between the stamp and the read.
iglu is version 4.2.2 from CRAN, with R 4.5.3, in `/srv/data/sladit-r/env` on the rig. iglu runs as a separate program. No line of it goes into a bundle or into the repository.
The 13 cards of class A, their margins and the R text of the cards are those of the first study.

## 3 · The set, its licence and the files that the tool reads

- One set: ShanghaiT2DM, a part of "Diabetes Datasets, ShanghaiT1DM and ShanghaiT2DM" (Zhao, Zhu, Wang and Rao). Collection DOI 10.6084/m9.figshare.c.6310860. Record DOI 10.6084/m9.figshare.21600933.v5.
- Data descriptor: Zhao and others, Scientific Data 10, 35 (2023), DOI 10.1038/s41597-023-01940-7.
- Licence: CC BY 4.0, as the public page of the record names it (coordinator, #25889). The result cites the collection and the descriptor.
- Sensor: FreeStyle Libre H, one stored value each 15 min, for 3 to 14 days. The people have type 2 diabetes.
- The set is one zip in one NAS folder. The tool refuses a zip whose SHA-256 is not `59b5f5c4053a32bb6b7827844a0191597dc82228fe88ce332a189fdfc659c4cb`.
- The tool reads only the Excel tables in the folder `Shanghai_T2DM` of the zip. The directory of the zip has 109 tables there.
- In each table it reads two columns only: `Date` and `CGM`. It finds each by its header cell. No other column leaves the Python reader.
- It does not read the folder `Shanghai_T1DM`, the two summary sheets, or a hidden entry of the zip.
- The tool takes the person and the period from the name of the table. It does not use the date of the name.

These limits hold:

1. No file of the set goes into the repository, a bundle, a fixture or a post. No value of a person goes there.
2. The result gives counts, shares of days and statuses only.
3. A post gives no file name of the set.

## 4 · The record and the eligible day

- A record is one calendar day of one person, by the stamps of the table itself.
- The tool writes each day as its own file, and both tools read that file.
- A full day has 96 cells. A day is eligible when it has 68 or more value cells, which is 70 % of 96, rounded up.
- The count is of the raw values of the table, before GlucoDex removes any. The tool counts a shorter day and does not read it.
- Two periods of one person can hold the same calendar day. The tool refuses that day for both, with the reason `day-in-two-periods`. The report counts these days.
- The reader keeps each stamp as the table gives it, to the second. A stamp that is 1 or 2 min off the grid of 15 min stays off the grid.
- An empty `CGM` cell is an absent cell. An empty `Date` cell is an absent row. No number goes in the place of either, and the report counts each.
- The days of one person are not independent. The report gives each count for days and for people.

## 5 · What the look showed, and the rule for each case

| What the probe found | Rule |
|---|---|
| 107 tables have the header `CGM (mg / dl)` | the unit is mg/dL, from the header, as in the first study |
| 2 tables have the header `CGM ` with no unit | the tool refuses each of the two, with the reason `no-unit-in-table` (Tern, #25914). The values are not a declared unit |
| Each cell of the `Date` column is a date cell | the reader writes the stamp to the second |
| Each value cell of the `CGM` column is a number with one decimal | each tool gets the number with its decimal. The reader does not round it |
| No table has a text cell for Low or High | the rule of section 8 of the first study stays in the tool, and no day of this set uses it |
| No cell is equal to 40 or to 500 | no rule is necessary |
| The smallest number is 39.6 mg/dL, which is 2.2 mmol/L | such a day stays in each status. Each tool gets the same number. The report counts the eligible days that hold a cell at 39.6 |

A cell at 39.6 can be a true reading, or it can be the low limit of the sensor. The table does not say which. So the result says that the study has no test of a censored cell.

Three more refusals are in the tool. The report counts each by its reason:

- `name-has-no-person`: the name of a table does not have the form person, period, date.
- `period-named-twice`: two tables have the same person and the same period. The tool refuses both.

  This rule compares only the tables that the reader accepts. The tool refuses a table with no unit first. A second table with that person and period is then alone, and the tool reads it.
- A table that the Python reader cannot open, or a table with no single `Date` column or `CGM` column.

## 6 · Class A: exact formula, one status for each card

| Card | Margin |
|---|---|
| Mean, SD | 1 mg/dL |
| CV | 0.5 points |
| GMI | 0.1 |
| Each of the five time-in-range shares | 1 point |
| LBGI, HBGI, J-index | 5 % of the iglu figure or 0.1 units, the larger |
| GRI | 1 point |

**One rule is new.** Note 1 of the first study showed that a status can rest on days where each tool gives zero.

- A day has a quantity for a card when GlucoDex or iglu gives a figure that is not zero.
- A day where each tool gives zero leaves the checked days of that card, with the reason `both-zero`.
- The reason `both-zero` needs two zeros. If one tool gives null, the rule of the first study for a null applies.
- PASS: 100 or more checked days, and 99 % or more of them are inside the margin, by counts.
- FAIL: 100 or more checked days, and fewer than 99 % of them are inside.
- UNDERPOWERED: fewer than 100 checked days. The card gets no PASS and no FAIL.
- For each card the report gives eligible, checked, excluded by cause, and inside, for days and for people. Checked plus excluded is eligible.
- For LBGI and HBGI the report also gives the count of checked days where the iglu figure is above 2. With fewer than 100 such days, the result says that the margin of 0.1 units decides the status.
- The study gives no status for the set of cards. The top verdict is UNKNOWN by design.
- No status pools days of the first study with days of this set.

**The effect of the cadence on the shares.** One cell of 96 is 1.04 points, and the margin stays at 1 point. So one different cell puts most days outside the margin. GlucoDex gives a share with one decimal, and that decimal decides the case.

On a day with 96 kept cells, the smaller of the two counts can be 0 to 95. For each of these 96 counts:

| Case | Inside the margin | Outside |
|---|---|---|
| iglu counts one cell more | 16 counts of 96 | 80 |
| GlucoDex counts one cell more | 8 counts of 96: 0, 12, 24 and so on | 88 |

- With 90 or with 68 kept cells, one different cell is outside for each count.
- Two different cells are outside in each case.
- Tern computed these counts with the margin function of the tool (#26108), and I computed them again.
- Version 2 of the plan said that one different cell always puts a day outside. This table replaces that sentence.
- A FAIL of a share has this explanation.

## 7 · Class B: descriptions, no status

- The cards on one day are MAGE, CONGA 1, 2 and 4, GVP and MAG.
- For each card the report gives the bias, the limits of agreement, the rank correlation and the pairs over 10 %.
- MAG: GlucoDex adds each step of the cadence, here 15 min. iglu uses a step of 60 min. A difference is a finding about the definition.
- ADRR and MODD: the record is the table of one period of one person. The report gives them as a description.
- A day that two periods hold stays in the table of each period for ADRR and MODD.
- The two area cards stay out of the study. iglu 4.2.2 has no function for them.

## 8 · The edges

- A reading equal to 70 mg/dL is in range. A reading equal to 180 mg/dL is in range. Below is under 70 and under 54. Above is over 180 and over 250.
- iglu gets the same cuts as explicit arguments where a function takes them.
- The values of this set have steps of 1.8 mg/dL, so a value is seldom on a cut. The selftest has eight made-up days for the values near each cut.
- Each day has 84 cells of 100 mg/dL and 12 cells of one value.
- The eight values are 52.2, 54, 68.4, 70.2, 180, 181.8, 248.4 and 250.2.
- On each day the five shares and GRI of the installed iglu are equal to those of GlucoDex.
- The report counts the readings equal to 54, 70, 180 and 250 in each record.

## 9 · The cleaning rule

The rule of the first study does not change. Both tools run on the cells that GlucoDex kept, because the question is the formula.
The report also gives each card of iglu on the raw day, with no status.
A day that GlucoDex refuses leaves each card, with the reason that GlucoDex gave.

## 10 · The stop rules and the one run

Each of these stops the work, and I post the cause:

- The SHA-256 of the zip is not the SHA-256 of section 3. The tool reads nothing and exits 2.
- The tool refuses more than half of the tables. The report says so, no card gets a status, and the tool exits 2.
- The run stops before it writes `report.json`. I post the exit code and the message. Nobody starts it again before a ruling.

**One run.** It runs in one scope with `MemoryMax=7G`, the limit for a corpus read (#25269), into a new folder outside the repository. The tool refuses a folder that holds a report. A second run needs a ruling of Tern and a note with its own stamps.

## 11 · What is expected

Many days have cells above 180, and some have cells above 250. Fewer days have cells below 70, and few have cells below 54.
Each card of class A with 100 or more checked days passes. A share card can have days outside the margin because of one different cell (section 6).
If a card has fewer than 100 checked days, it is UNDERPOWERED again, and the result says so.

## 12 · What the study cannot show

- It does not show that a card is clinically right, and it lifts no grade by itself.
- iglu is a second implementation. It is not a reference measurement.
- The people are patients of two hospitals in one city, with one sensor model.
- It has no test of a censored cell, of a file in mmol/L, or of a cadence of 1 min.
- GlucoDex gives the mean and the SD as whole numbers, so the study cannot see a small fault in them.
- It says nothing about the Stability Score, the dawn rise or the fusion cards.

## 13 · What the selftest holds

The selftest uses made-up tables only. With R and Python it has 166 assertions, and the 99 assertions of the first study are among them.

- Made-up `.xls` and `.xlsx` tables in a made-up zip. The reader gives each cell back with its decimals and each stamp to the second.
- A table with no unit, and a day in two periods.
- A day of 67 cells beside a day of 68 cells.
- A cell at 39.6, a stamp off the grid, and an empty cell of each column.
- A zip with a different SHA-256, from the command line: exit 2, and the tool writes nothing.
- A zip with 2 of 3 tables refused: exit 2, and no card gets a status.
- Two tables with one person and one period, and a table with a bad name: the tool refuses each.
- The rule `both-zero` and the count of days above 2.
- The eight days of section 8, and one different cell at a count of zero in each direction.
- I put 16 faults into a copy of the tool, one at a time. The selftest failed on each of the 16.
- The first reader did not change. The old tool and the new tool read one made-up input of the first format. It has 4 people and 36 days. The two reports are equal, except for the time and the hash of the tool.

## 14 · What the stamp names

| Item | Value |
|---|---|
| Tool | `tools/sladit-agreement.mjs`, SHA-256 `35f73f0ad53eaafb88aad81bcbf9993998bb4a4414b260e15e0d7f22c4a554e1` |
| Commit that holds the tool and the file under test with these hashes | `8adc2577a21122144714702087fae35ac87f429a` |
| File under test | `glucodex-dsp.js`, SHA-256 `ccc084d0a1bcb5a3015529d2aed3fa1aef6cb2b7a3e55669905ab2850677e01a` |
| Reference | iglu 4.2.2 on R 4.5.3 |
| R text of the tool | SHA-256 `e93b70177f9a8090bdabe6b43d42dfe8f35efc1565526b86f83fea03967d9bc6`. It is the hash of the first study |
| Python text of the tool | SHA-256 `1e8f6fac679e23aabc1066c14a9fa80abae06b72c1ca7e6fa12c01c0989e65e6` |
| Reader of the tables | Python 3.14.8, xlrd 2.0.1, openpyxl 3.1.5, outside the repository |
| Zip of the set | the SHA-256 of section 3 |

- The command `node tools/sladit-agreement.mjs --stamp --rscript <Rscript> --python <python>` prints these values.
- The report of the run carries the same values and the SHA-256 of this text.
- The report can name a later commit. The hashes and the versions must be equal to this table.
- A report with a different hash or version is not a result of this text.
- Tern read the tool, its selftest and this text before the stamp (board #26108, #26125 and #26250).
