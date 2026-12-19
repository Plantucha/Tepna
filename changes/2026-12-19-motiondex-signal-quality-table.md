---
bump: minor
type: added
brief: SIGNAL-QUALITY-TABLE-2026-11-14-BRIEF.md
---

MotionDex shows the shared signal-quality table above the key metrics. The table has one column each for the armband accelerometer, the chest accelerometer, the gyroscope and the magnetometer.

The coverage cell gives the share of the recording that holds a sample. The flatline cell counts each run of one second or more in which all three axes hold one value.

The axis-rate cell gives the rate of the device clock against the host clock. It gives its reason when the file holds only one clock.

A rich export carries the same facts in `signalQuality`. The normal export does not change.
