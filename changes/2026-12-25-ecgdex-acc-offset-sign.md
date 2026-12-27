---
bump: patch
type: fixed
---
ECGDex: the times of the chest accelerometer are correct when it starts before or after the ECG.

The offset had the wrong sign at five places. So each time was wrong by two times the offset: the movement onsets, the breathing epochs, the walks, the cadence epochs and the motion trace. With an accelerometer that starts 60 s after the ECG, a movement at 900 s read 780 s. The Integrator reads the movement onsets, so it got the wrong time also.

The epoch motion and the posture already had the correct sign. A recording where both streams start together does not change.
