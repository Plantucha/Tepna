---
bump: patch
type: fixed
brief: none
---

The HRVDex exports separate an absent value from a value of 0.

- An absent VO2 max category is `null` in the JSON export and an empty cell in the CSV export. Before, both files held a dash as text. The table on the page still prints a dash.
- A vendor score of 0 now has its key in `measurements[].composites` of the bus export. Before, the export left it out, as if the cell was blank. This applies to Stress, Energy, Focus, SNS, PSNS, Coherence and HRV Score.
- A blank cell and a negative score still leave no key.
