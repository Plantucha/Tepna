<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Result: the GlucoDex cards against iglu on one open CGM set (Sladit)

- **Pre-statement:** `pre-statements/2026-12-25-sladit-cgm-agreement.md`, stamped 2026-12-25 12:52 GMT.
  Its SHA-256 is `f74632886bbd1d59bad99031c854abcf1775fe03a498e0461b98f0f3efbcecc9`.
- **The read:** one run, 2026-12-25 13:56:09 to 13:57:09 UTC, at commit `cbad822315`.
  It started after the stamps, after the push of the pre-statement and after the GO in board #25676.
- **Command:** `node tools/sladit-agreement.mjs --src DIR --out DIR --rscript RSCRIPT --prestatement pre-statements/2026-12-25-sladit-cgm-agreement.md`.
- **SHA-256 of `report.json`:** `a770c6ecfae3611d122b094d372bd4da59928e211f1314424f576e79e7f65cd1`.
- **The stamp table (section 12):** the report gives the same three hashes and the same two versions.
  Tool `6907e41ca1da575c`, `glucodex-dsp.js` `d3187f0723048e6f`, R text `e93b70177f9a8090`, iglu 4.2.2 on R 4.5.3.
- **Set:** BIG IDEAs, PhysioNet big-ideas-glycemic-wearable 1.1.3, doi:10.13026/aw6y-fc44, Open Data Commons Attribution License v1.0.
- **Deviations from the pre-statement:** none in the method. One gap of the text showed in the run: see ADRR below.

## The answer

**The study gives no status for the set of cards: UNKNOWN by design (section 4). 13 of 13 class A cards have the status PASS.**

Each PASS is a statement about this set, this sensor and iglu 4.2.2. It is not a statement about clinical accuracy.

## Populations

- People: 16. People that the tool refused: 0.
- Days: 150. Eligible days, with 202 cells or more: 115. Short days: 35. The tool counted the short days and did not read them.
- Eligible days that GlucoDex refused: 0. Days that kept fewer than 202 cells: 0.
- Records with a Low or a High cell: 0. The run did not test that path on real data.
- Days with a removed warm-up: 0. Days with a suspect opening: 0. Bridged cells: 2.
- Rows not read: 180 with no stamp and 2 that are not a glucose value.
  Rows with no value: 0. Rows with a bad stamp: 0. Rows with a bad value: 0.

## Class A

| card | margin | status | days inside | days checked | days excluded | people checked | people with a day outside |
|---|---|---|---|---|---|---|---|
| mean | 1 mg/dL | PASS | 115 | 115 | 0 | 16 | 0 |
| sd | 1 mg/dL | PASS | 115 | 115 | 0 | 16 | 0 |
| cv | 0.5 points | PASS | 115 | 115 | 0 | 16 | 0 |
| gmi | 0.1 % | PASS | 115 | 115 | 0 | 16 | 0 |
| below54 | 1 points | PASS | 115 | 115 | 0 | 16 | 0 |
| below70 | 1 points | PASS | 115 | 115 | 0 | 16 | 0 |
| inRange | 1 points | PASS | 115 | 115 | 0 | 16 | 0 |
| above180 | 1 points | PASS | 115 | 115 | 0 | 16 | 0 |
| above250 | 1 points | PASS | 115 | 115 | 0 | 16 | 0 |
| lbgi | 5 % of the iglu figure or 0.1 units, the larger | PASS | 115 | 115 | 0 | 16 | 0 |
| hbgi | 5 % of the iglu figure or 0.1 units, the larger | PASS | 115 | 115 | 0 | 16 | 0 |
| jIndex | 5 % of the iglu figure or 0.1 units, the larger | PASS | 115 | 115 | 0 | 16 | 0 |
| gri | 1 points | PASS | 115 | 115 | 0 | 16 | 0 |

No card has an excluded day, so no exclusion cause exists. The 115 days come from 16 people, and they are not independent.
Pooled pairs, a description and not a status: 1495 inside of 1495 checked.

## Class B: descriptions, no status

The difference is GlucoDex minus iglu.

| card | pairs | records | absent | bias | SD of the difference | limits of agreement | rank correlation | pairs over 10 % |
|---|---|---|---|---|---|---|---|---|
| mage | 115 | 115 | 0 | -1.8315 | 4.9038 | -11.4429 to 7.78 | 0.9761 | 18 |
| conga1 | 115 | 115 | 0 | 0.0981 | 0.3367 | -0.5619 to 0.7581 | 0.9974 | 0 |
| conga2 | 115 | 115 | 0 | 0.0881 | 0.3465 | -0.5912 to 0.7673 | 0.9986 | 0 |
| conga4 | 115 | 115 | 0 | 0.1189 | 0.3183 | -0.505 to 0.7428 | 0.9991 | 0 |
| adrr | 0 | 115 | 115 | none | none | none | none | none |
| gvp | 115 | 115 | 0 | 0.9004 | 0.5123 | -0.1037 to 1.9046 | 0.9976 | 9 |
| mag | 115 | 115 | 0 | 14.7296 | 4.9987 | 4.9322 to 24.5271 | 0.7098 | 115 |
| modd | 16 | 16 | 0 | 0.0469 | 0.341 | -0.6214 to 0.7151 | 0.9963 | 0 |

- **MODD:** its record is the file of one person, so it has 16 pairs.
  iglu gave 230 errors, each "not a finite number" for MODD on a record of one day. That is 115 days in each of 2 legs.
- **ADRR: 0 pairs, reason `under-2-pairs`.** GlucoDex gives an ADRR only for a record of 2 days or more.
  Each record of this run is one day, so GlucoDex gave no ADRR on 115 of 115 records. iglu gave a figure on each.
  The pre-statement put ADRR with the cards "each on one day". That was a gap of the text. The run says nothing about ADRR.
- **MAG:** each of the 115 pairs differs by more than 10 %, with a bias of 14.7296. The cause is not known from this run.
  Section 5 calls such a difference a finding about the definition. It is not a FAIL.
- **Cards that left the study:** `aucBelow70` and `aucAbove180`.
  iglu 4.2.2 has no function for the area below 70 or the area above 180.
  Its `auc` is the mean hourly area under the whole trace (section 5).

## Limits

- One run, one set, 16 people, one sensor model. The result says nothing about a second set or a second sensor.
- iglu is a second implementation. It is not a reference measurement.
- No record holds a Low or a High cell. The censored path stays tested on made-up records only.
- The selftest of the tool ran on made-up records before the stamp.
- Tern read the tool before the stamp (board #25666).
- No file of the set is in the repository. The report stays outside the repository.
