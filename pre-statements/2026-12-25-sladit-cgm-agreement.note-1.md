<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Note 1: the days on which both tools give zero (Sladit)

- **Pre-statement:** `pre-statements/2026-12-25-sladit-cgm-agreement.md`.
- **Result:** `pre-statements/2026-12-25-sladit-cgm-agreement.result.md`, stamped 2026-12-25 13:59:12 GMT.
- **This note changes neither text.** Each of them keeps its stamps.
- **Source of the addition:** the ruling of Tern in board #25780, part 5. It came after the result stamp.
  Tern read this note and asked for two changes in board #25794. The note has them.
- **No new run.** Each count comes from the saved `report.json` of the one run.
  Its SHA-256 is `a770c6ecfae3611d122b094d372bd4da59928e211f1314424f576e79e7f65cd1`.

## Why the count is necessary

The people of the set have glucose in the normal range or a little above it.
On many days no cell is below 54 or above 250, so GlucoDex and iglu each give zero.
Agreement on such a day shows only that the two tools find no cell there.
A PASS of a share card can thus rest on few days with a real quantity.

## The counts

Population: the 115 eligible days of 16 people. The iglu figure is the figure on the kept cells.
Zero for GlucoDex is the value 0. Zero for iglu is a value nearer to 0 than 0.000000001.

| card | status in the result | days where each tool gives zero | days with a quantity | people with such a day | GlucoDex zero | iglu zero |
|---|---|---|---|---|---|---|
| below54 | PASS | 110 | 5 | 4 | 110 | 110 |
| below70 | PASS | 97 | 18 | 6 | 97 | 97 |
| inRange | PASS | 0 | 115 | 16 | 0 | 0 |
| above180 | PASS | 69 | 46 | 11 | 69 | 69 |
| above250 | PASS | 114 | 1 | 1 | 114 | 114 |
| lbgi | PASS | 0 | 115 | 16 | 12 | 0 |
| hbgi | PASS | 0 | 115 | 16 | 10 | 0 |
| gri | PASS | 57 | 58 | 14 | 57 | 57 |

## What the counts tell

- **`above250`: the PASS rests on 1 day of 1 person.** This set does not test that card.
- **`below54`: the PASS rests on 5 days of 4 people.** That is far below the 100 days that the text needs for a status.
- **`below70`: 18 days of 6 people.** That is also below 100 days.
- `above180` has 46 days with a quantity, and `gri` has 58. Each is below 100 days.
- `inRange`, `lbgi` and `hbgi` have a quantity on each of the 115 days.
- GlucoDex gives the value 0 for `lbgi` on 12 days and for `hbgi` on 10 days.
  iglu gives a figure below 0.05 on each of those days, and each day is inside the margin of 0.1 units.
  The cause: GlucoDex rounds the two cards to one decimal, so a figure below 0.05 becomes 0.
- The margin of 5 % is larger than 0.1 units only where the iglu figure is above 2.
  For `lbgi` that is 6 days of 2 people. For `hbgi` that is 4 days of 4 people.
  On each other day the PASS of the two cards rests on the margin of 0.1 units.

## The MAG difference of the result

The result says that MAG differs by more than 10 % on 115 of 115 pairs, with no known cause.
Tern gave the cause in board #25794, and I examined the two sources.

- GlucoDex adds the change between each two adjacent cells. The cadence of each eligible day here is 5 min.
- iglu 4.2.2 uses a step of 60 min. Its function `mag` has the default `n = 60`.
  The R text of the run does not change that default.
- Tern ran the two formulas on one made-up day.
  The step of 60 min gave 4.9, and the step of 5 min gave 27.5.
- So the difference is a different step, 5 min and 60 min. It is a finding about the definition (section 5).
- The run did not test this cause on the set. No new run tested it.

## The status of this note

- The pre-statement counts each eligible day as a checked day, so the statuses of the result stay.
- The rule of 100 days with a quantity is not in the pre-statement. I do not apply it after the read.
- A reader must not use the PASS of `below54`, `below70`, `above180`, `above250` or `gri` without these counts.
- A set of people with diabetes is necessary to test those five cards on days with a quantity.
