---
bump: patch
type: fixed
brief: none
---

OverDex and Data Unifier count a repeated row of an HRV summary file one time. Before, each repeat added a measurement and its events, and it moved the cross-night mean. The export states the count of the removed rows in `recording.rowsRepeated`. Both pages also show that count as a warning.

A row with no Mode or no MxDMn no longer gives a warning about the range of these values.
