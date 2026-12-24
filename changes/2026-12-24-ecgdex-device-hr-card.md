---
bump: minor
type: fixed
brief: none
---

The ECGDex card "Device HR — Heart-Rate Cross-Check" no longer hides a real disagreement.

The figures on the card can change for a recording that you load again.

- The limit of 45 bpm around the ECG median now applies to the ECG side only. The device keeps each value from 30 to 220 bpm. A device value far from the ECG thus shows in the error, the range and the correlation.
- The `Range` row gives the seconds that each side lost to its limit.
- A second counts as compared only when both sides have a value in it. The 9 s median no longer fills an absent second. The count and the coverage can thus go down.
- Each drawn point is the median of its time window, and an empty window is a gap. A short burst does not show in the line. The largest error stays in the table.
- The note says that the device value has two averages and that the ECG value has one.
