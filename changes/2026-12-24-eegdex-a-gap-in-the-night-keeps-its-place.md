---
bump: patch
type: fixed
brief: none
---

EEGDex gives the fall of slow-wave activity over the stretches of the night, and no longer over the stretches that it could measure. A stretch with no usable epoch left the list, and the next one took its number. A night that falls by 20 % per period then read 30 %. An excluded stretch now keeps its number, and its place in the chart is empty. Wake alone between two REM periods is not a stretch.

EEGDex no longer gives a sleep latency or a REM latency when no scored epoch comes before the first sleep epoch. Nobody saw the onset in that case. Two hours with no stage before the first sleep epoch gave a sleep latency of 120 min before.
