---
bump: patch
type: fixed
brief: none
---
A change of the sample rate no longer hides a loss in the MotionDex coverage. The coverage now takes the expected rows from the step of each part of the file. Before, one median step served the full file. If the file has more rows than expected, the coverage is absent and gives the reason `more-rows-than-expected`.
