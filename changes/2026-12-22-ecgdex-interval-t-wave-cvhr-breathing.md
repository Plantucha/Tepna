---
bump: minor
type: fixed
brief: none
---

ECGDex keeps a steady rhythm slower than 30 bpm or faster than 200 bpm as it is. It reports one long interval between normal beats with its measured length. ECGDex counts fewer tall T waves as a second beat, but some still count. The same rule loses some early beats that are wide. It can also change the signal quality mark of a beat, through the second beat detector.

The breathing rate from the R-peak height is absent when that height has no breathing rhythm. The breathing rate from the chest accelerometer has the same limit, so a weak rhythm in it gives no rate. Sensor noise on a still chest is not counted as steps.

ECGDex and PpgDex count a heart-rate cycle that ends with a fast rise. The count of corrected intervals now holds only the intervals that got a new value, not each interval with a mark.
