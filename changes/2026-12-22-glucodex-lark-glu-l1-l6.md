---
bump: patch
type: fixed
brief: none
---

Correct six GlucoDex readings and the words on the stability card.

A file in mmol/L uses the mmol/L edges, so 10.0 counts in range. GVP and MAG read a 5-min trace, so a flat wearer reads flat at 1 min. Only a declared sensor change removes the first hour. At any other start the low readings count, and the quality card names them. A new sensor with no declared start can thus show a false low in its first hour.

A meal window crosses midnight. GlucoDex scores a meal from a food log at its own dates, and adds the foods of one meal together. A diet correlation gets a strength word from 7 days, and only above the 5 % critical value.

The stability card names only what its score reads. The top tier no longer says "tight, in-range control", because the score does not read the mean. A lower tier names the term that took the most points: time above range, time below range or CV.

One band table grades each metric on the card, the table and the guide. The J-index turns red at 40 and not at 45. Level 1 time below range is green up to its printed goal of 4 %. The CV of a day part turns red at 42 %. CONGA has no grade.

The sensor bias says "reads 38 low" where it printed +38. The exported sign does not change.

The export gains `moddPairs`, the count of reading pairs behind MODD. A MODD from less than two days shows its count and gets no grade. Data confidence is now graded heuristic. The guide takes the formulas of the code, and it lists 32 metrics that it did not name.
