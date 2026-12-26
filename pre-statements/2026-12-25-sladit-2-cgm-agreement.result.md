<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Result: the GlucoDex cards against iglu on a second open CGM set (Sladit 2, ShanghaiT2DM)

- **Pre-statement:** `pre-statements/2026-12-25-sladit-2-cgm-agreement.md`, stamped 2026-12-25 18:42:31 GMT.
  Its SHA-256 is `a6890abe3c59d74615977178fd92b3d65b1be9635c3064d6ee95046aac9cf0ab`.
- **The read:** one run, 2026-12-25 18:44:02 to 18:50:43 UTC, at commit `834a6042e9`.
  It started after the stamps, after the push of the pre-statement and after the GO in board #26276.
- **Command:** `node tools/sladit-agreement.mjs --zip ZIP --out DIR --rscript RSCRIPT --python PYTHON --prestatement pre-statements/2026-12-25-sladit-2-cgm-agreement.md`.
- **SHA-256 of `report.json`:** `77ec6f946c9289ab53f8ff27d358a89154047ead9ab118a5a8e1ca297cf9cdef`.
- **The stamp table (section 14):** the report gives the same hashes and the same versions.
  Tool `35f73f0ad53eaafb`, `glucodex-dsp.js` `ccc084d0a1bcb5a3`, R text `e93b70177f9a8090`, Python text `1e8f6fac679e23aa`, zip `59b5f5c4053a32bb`.
  iglu 4.2.2 on R 4.5.3. Python 3.14.8, xlrd 2.0.1, openpyxl 3.1.5.
- **Set:** ShanghaiT2DM, a part of "Diabetes Datasets, ShanghaiT1DM and ShanghaiT2DM" by Zhao, Zhu, Wang and Rao.
  Record doi:10.6084/m9.figshare.21600933.v5, collection doi:10.6084/m9.figshare.c.6310860, licence CC BY 4.0.
  Data descriptor: Zhao and others, Scientific Data 10, 35 (2023), doi:10.1038/s41597-023-01940-7.
- **Deviations from the pre-statement:** none.
- **Review:** Tern read the verdict, the counts and the stamp of the report, and accepted the result (board #26301).

## The answer

**The study gives no status for the set of cards: UNKNOWN by design. 12 of 13 class A cards have the status PASS, and `below54` is UNDERPOWERED.**

Each PASS says that GlucoDex agrees with iglu 4.2.2 on this set and this sensor. It is not a statement about clinical accuracy, and no grade goes up.

## Populations

- Tables: 109. The tool read 107 and refused 2, each with the reason `no-unit-in-table`. No stop rule applied.
- People: 98. Periods: 107. 90 people have one period, 7 have two, and 1 has three.
- Days: 1263. Eligible days, with 68 cells or more: 1065. Short days: 196. Days in two periods: 2.
  The tool counted the short days and the days in two periods, and did not compare them.
- Eligible days that GlucoDex refused: 0. Days that kept fewer than 68 cells: 0.
- Eligible days with a cell at 39.6 mg/dL: 29. Eligible days with a cell at 500: 0.
  Records with a censored cell: 0. The run did not test that path on real data.
- Days with a removed warm-up: 0. Days with a suspect opening: 2. Bridged cells: 2.
- Rows that the reader did not use: 58. Of these, 45 have no stamp and 13 have no value.
  Rows with a bad stamp: 0. Rows with a bad value: 0.

## Class A

| card | margin | status | days inside | days checked | days excluded | people checked | people with a day outside |
|---|---|---|---|---|---|---|---|
| mean | 1 mg/dL | PASS | 1065 | 1065 | 0 | 98 | 0 |
| sd | 1 mg/dL | PASS | 1065 | 1065 | 0 | 98 | 0 |
| cv | 0.5 points | PASS | 1065 | 1065 | 0 | 98 | 0 |
| gmi | 0.1 % | PASS | 1065 | 1065 | 0 | 98 | 0 |
| below54 | 1 points | UNDERPOWERED | 63 | 63 | 1002 | 29 | 0 |
| below70 | 1 points | PASS | 229 | 229 | 836 | 61 | 0 |
| inRange | 1 points | PASS | 1062 | 1062 | 3 | 98 | 0 |
| above180 | 1 points | PASS | 824 | 824 | 241 | 95 | 0 |
| above250 | 1 points | PASS | 302 | 302 | 763 | 70 | 0 |
| lbgi | 5 % of the iglu figure or 0.1 units, the larger | PASS | 928 | 928 | 137 | 97 | 0 |
| hbgi | 5 % of the iglu figure or 0.1 units, the larger | PASS | 1063 | 1063 | 2 | 98 | 0 |
| jIndex | 5 % of the iglu figure or 0.1 units, the larger | PASS | 1065 | 1065 | 0 | 98 | 0 |
| gri | 1 points | PASS | 909 | 909 | 156 | 98 | 0 |

- **`below54` is UNDERPOWERED.** It has 63 checked days, and the minimum is 100. Each of those days is inside the margin.
- **Each excluded day has the reason `both-zero`.** GlucoDex and iglu each gave zero, so the day holds no quantity for that card.
- **Days above 2.** Checked days with an iglu figure above 2: 115 for LBGI and 616 for HBGI.
  Below that figure the margin of 0.1 units is the larger one.
- **One different cell.** Section 6 says that one different cell can put a share card outside its margin at this cadence. The shares were at that risk, and no day was outside.
- The 1065 days come from 98 people, and they are not independent.
- Pooled pairs, a description and not a status: 10705 inside of 10705 checked.

## Class B: descriptions, no status

The difference is GlucoDex minus iglu.

| card | pairs | records | absent | bias | SD of the difference | limits of agreement | rank correlation | pairs over 10 % |
|---|---|---|---|---|---|---|---|---|
| mage | 1065 | 1065 | 0 | -0.4426 | 3.8285 | -7.9464 to 7.0612 | 0.9937 | 55 |
| conga1 | 1065 | 1065 | 0 | 0.4121 | 0.4265 | -0.4238 to 1.248 | 0.9989 | 5 |
| conga2 | 1065 | 1065 | 0 | 0.3015 | 0.4481 | -0.5768 to 1.1797 | 0.9995 | 2 |
| conga4 | 1065 | 1065 | 0 | 0.2905 | 0.4882 | -0.6663 to 1.2472 | 0.9996 | 0 |
| gvp | 1065 | 1065 | 0 | 1.1747 | 0.8149 | -0.4225 to 2.772 | 0.9932 | 472 |
| mag | 1065 | 1065 | 0 | 6.6183 | 2.6757 | 1.3739 to 11.8627 | 0.94 | 1063 |
| adrr | 107 | 107 | 0 | 0.0186 | 0.1458 | -0.2672 to 0.3044 | 0.9998 | 0 |
| modd | 107 | 107 | 0 | 0.2036 | 0.305 | -0.3943 to 0.8015 | 0.9993 | 0 |

- **MAG:** GlucoDex adds each step of the cadence, here 15 min. iglu uses a step of 60 min. The difference is a finding about the definition.
- **ADRR and MODD:** the record is the table of one period of one person, so each has 107 pairs.
- iglu gave 2130 errors, each "not a finite number" for MODD on a record of one day. That is 1065 days in each of 2 legs.
  The MODD row above comes from the period records.
- The two area cards stayed out of the study. iglu 4.2.2 has no function for them.

## What was expected (section 11, as written)

> Many days have cells above 180, and some have cells above 250. Fewer days have cells below 70, and few have cells below 54.
> Each card of class A with 100 or more checked days passes. A share card can have days outside the margin because of one different cell (section 6).
> If a card has fewer than 100 checked days, it is UNDERPOWERED again, and the result says so.

Each card with 100 or more checked days has the status PASS. One card has fewer than 100 checked days, and it is UNDERPOWERED.

## What the study cannot show (section 12, as written)

> - It does not show that a card is clinically right, and it lifts no grade by itself.
> - iglu is a second implementation. It is not a reference measurement.
> - The people are patients of two hospitals in one city, with one sensor model.
> - It has no test of a censored cell, of a file in mmol/L, or of a cadence of 1 min.
> - GlucoDex gives the mean and the SD as whole numbers, so the study cannot see a small fault in them.
> - It says nothing about the Stability Score, the dawn rise or the fusion cards.

## What this file does not hold

It holds no file name of the set, no person and no single day. The run folder stays outside the repository.
