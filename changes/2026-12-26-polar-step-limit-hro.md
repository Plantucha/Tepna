---
bump: patch
type: fixed
brief: none
---
A Polar frame shows a small loss before it as a gap.

- `decode_frame` took a step up to 1.1 times the nominal step as the rate of the sensor. A loss of up to 10 % of the next frame was thus hidden.
- For 5 lost samples before an ECG frame of 73 samples, the first sample was 38 ms early.
- The limit is now 1.02, in `STEP_MAX_RATIO`. The slowest measured sensor is 0.6 % under its nominal rate, so its own rate stays in use.
- One lost sample in 73 still passes. New captures only: no file changes.
