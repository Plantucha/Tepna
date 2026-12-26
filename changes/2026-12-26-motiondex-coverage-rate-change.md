---
bump: patch
type: fixed
nodes: [MotionDex]
brief: none
---

A change of the sample rate no longer hides a loss in the MotionDex coverage. The coverage now takes the expected rows from the step of each part of the file. Before, one median step served the full file. If the file has more rows than expected, the coverage is absent and gives the reason `more-rows-than-expected`.

This needs stamps with even steps. A stream with late or uneven stamps keeps the one median step, so a change of its rate can still hide a hole. Rows that arrive together after a stall do not read as a faster rate, also when the stall lost some rows. An uneven stretch between two parts of one rate takes that rate.
