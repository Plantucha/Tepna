---
bump: patch
type: fixed
brief: none
---
EEGDex states the band power in the square of the amplitude unit. The total power read 14 % to 18 % of the true value, and the share changed with the sample rate. The relative shares, the spectral edge and the slow-wave decay do not change. Do not compare the total power with an export from an earlier version.

EEGDex counts a spindle across the edge of two 30 s epochs one time. It gave two detections before, or none when each half was short. The spindle belongs to the epoch in which it starts.
