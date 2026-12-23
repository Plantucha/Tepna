---
bump: patch
type: fixed
brief: none
---

MotionDex does not read a strap that is off as a still person. An epoch with more than 20 % of its rows below 0.05 g now leaves the covered set with the reason `sensor-off`. When no epoch remains, the immobile share, the activity count and the movement index are empty and name that reason. When some epochs remain, the tiles give the number of refused epochs. A strap at rest on a table still shows 1 g, and this rule does not find it.
