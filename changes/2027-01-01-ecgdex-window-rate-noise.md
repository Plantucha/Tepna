---
bump: minor
type: fixed
brief: none
---

The 5-minute heart rate of ECGDex leaves out the seconds that noise made unreadable. Before, beats that noise replaced or removed stayed in the mean. In made-up records, the rate of such a window was then up to about 9 bpm wrong.

- A beat does not count when such a second is at most 2 seconds from it.
- If these seconds are 10% or more of a window, the window has no heart rate. The page, the report and the exports name the cause.
- A window with fewer than 20 beats left has no heart rate.
- A short burst of strong noise can also remove the rate of a window when the heart rate is steady. The beat filter then drops about one minute of clean beats.
- The page of a saved export names the cause too.
- The new field `hrReadSec` gives the seconds behind the rate. It is there only when a window leaves out seconds.
- If no window has a heart rate, "Mean HR" is absent. It no longer shows the mean of the whole recording.
- SDANN needs 3 windows with a heart rate.
- The resting heart rate of a long recording needs 3 windows with a heart rate too.

In a recording with no such second, the exports stay the same. There is one exception. It is a long recording with a heart rate in fewer than 3 windows. Such a recording loses its resting heart rate and its VO₂max estimate. rMSSD, SDNN, pNN50 and the frequency bands do not change. No evidence grade changes.

The row "Whole-record mean" still contains the noise. A later change repairs it.
