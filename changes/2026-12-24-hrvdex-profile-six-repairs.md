---
bump: minor
type: fixed
brief: none
---

HRVDex reads the profile in six new ways:

- The VO₂max estimate no longer stands as your VO₂max test result. The deviation from the test result needs a value that you enter.
- The VO₂max estimate takes the resting heart rate that you enter. With no entry, it takes the rate of the file that you load. Before, the first load of a file used the rate of the file before it.
- A synthetic file writes no detected value to the shared profile.
- A change of age, blood pressure or body data computes the VO₂max and adaptation potential columns again at once.
- The VO₂max category and percentile, the ideal weight and the BMR stay empty until you enter a sex. Before, HRVDex used the male values.
- The resting heart rate needs three or more morning or all-night readings. Before, the median of any readings had that name.
