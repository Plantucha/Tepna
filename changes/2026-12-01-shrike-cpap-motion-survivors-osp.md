---
bump: patch
type: changed
brief: none
---

Add two mutation-kill groups to the test suite for the real survivors of the 2026-11-30 sweeps of
`cpapdex-dsp.js` and `motiondex-dsp.js`. The groups pin 8 CPAPDex arms and 20 MotionDex arms: the
mode cut, the sample-rate guard, the large-leak cut, the leak-quality NaN guard, the desaturation
minimum duration, the analyzed-hours span guard and the two CSR cross-check arms; and, on MotionDex,
the gravity bounds, the posture cuts, the movement-index coverage guard, the header axis map, the
accelerometer full-scale bound, the three stamp-of-zero guards, the breath refractory, the chest
floors and their refusal reason, the three signal-quality flag cuts, and the drawn-axis arms. No
source file changes.
