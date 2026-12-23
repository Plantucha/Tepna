---
bump: minor
type: fixed
brief: none
---

ECGDex keeps the motion of a night in its true epochs when the strap file has absent rows. Before, each absent stretch moved all later motion, posture and chest breathing to an earlier time. The last epochs of the night then had no value.

The accelerometer rate now comes from the stamps and is not a whole number. A strap of 25.35 Hz read as 25 Hz, and that alone moved the end of a night. The breathing rate and the step rate of the strap use the same number, so they move by the same small share. The page and the export show the rate with two decimals. A strap that loses rows every few seconds keeps its true rate, so the covered share is also true. On a file with host stamps only, losses shorter than 0.5 seconds still lower the rate.

An epoch with too few rows now has no motion value, and the export names the reason `low-acc-coverage` in `motionIndexReason`. `motionObservedPct` gives the share of the night that the rows cover. Both fields are present only when rows are absent, also when the strap starts late or ends early by more than 30 seconds. A file with a whole-number rate and no absent stretch gives the same export as before.

A stretch counts as absent when two rows are more than 1 second apart. Shorter losses count when their sum moves the end of the file by more than 30 seconds. A strap whose true rate is not the rate of the file gets the same repair. `motionRowsAdded` and `motionRowsLeftOut` give the count of rows that this second test changed, and both are present only when it acted.
