---
bump: patch
type: fixed
nodes: [OverDex]
---

The length of a Polar motion file now comes from the clock of the sensor. Before, it came from the clock of the phone. If the phone clock went back during a night, OverDex and Data Unifier refused the file as too short. If it went forward, they accepted a file of less than one second.

A file with no phone time stays refused, and the reason now says so. If the file has no sensor clock and the phone clock goes back, the reason names that step.
