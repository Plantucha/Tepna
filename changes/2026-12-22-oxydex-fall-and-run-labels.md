---
bump: patch
type: fixed
brief: none
---

OxyDex measures the fall and the rise of a desaturation between the same two levels.

The old fall had the depth of the whole fall and only the time after the 4 % threshold. On two recorded nights it read five and six times too steep. A 20 s fall with a 20 s rise could thus read "Abrupt".

The mean dip slope, the Desaturation Asymmetry and the Recovery Index change. The overall score and the ranked list read the Recovery Index, so they can change too. A fall with a hole before the threshold has no slope, and `meanDipSlopeN` counts the falls that have one. The asymmetry label is "Abrupt", "Symmetric" or "Gradual". It names no cause, because SpO2 alone does not separate obstructive from central events.

Two labels read the length of a run and not the number of runs. Twelve HR runs of 50 s are a usual night and read "Occasional". A run of 5 minutes or more reads "Long (possible firmware artifact)". SpO2 at 99 % or more for 10 minutes, or for 10 % of the record, reads "Sensor lift possible". These limits are our own.

Files exported before this version hold the old values. The HR Asymmetry entry of the registry now states a ratio.
