---
bump: patch
type: fixed
---
ECGDex now uses an accelerometer stream that starts before the ECG, and a hole in the ECG no longer cuts the motion short.

- The node refused a stream that started more than 2 s before the ECG, although the two overlapped. It then lost the posture, the motion and the breathing rate of the accelerometer. It now refuses only a stream that does not overlap the ECG.
- The end of the time axis was the active time, which leaves the holes out. After a hole of 1 h, the last hour of movements did not reach the Integrator. The axis now ends at the last beat.
- The summary export has a new key, `acc.offReason`. It gives the cause when the stream has no place against the ECG.
