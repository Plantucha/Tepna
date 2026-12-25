---
bump: patch
type: fixed
nodes: [Integrator]
brief: none
---

The Integrator longitudinal view keeps one reading for each node and date. When a day has several readings, the one with the latest start now stays, whatever the order of the files.

The trend card, the coverage grid and the pair card print how many readings are left out, in the unit of the file. Two starts less than one minute apart are one reading, and the newer file wins. A generated row no longer replaces a real one. The import line counts the rows that stayed and the items that have no date. A node that does not weigh by coverage, such as HRVDex, no longer shows its points as "coverage unknown".
