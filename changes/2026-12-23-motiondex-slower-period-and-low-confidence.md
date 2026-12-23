---
bump: patch
type: fixed
brief: none
---
MotionDex no longer reads slow breathing as two times its rate, and an unsure tracker no longer gives a rate. This change removes the two limits that the change of 2026-12-22 named.

Slow breathing that is not a sine has a second harmonic. The band-pass removes the breath and keeps the harmonic, so 6 /min read 12. A new check compares the signal after one and after two periods, from 0.08 Hz up. A window that repeats much better after two periods has no rate, with the reason `slower-period`.

When the tracker ran and kept no window, the rate is null with the reason `low-confidence`. Before, a count of zero crossings replaced it. The card, the multi-night view and the Integrator name both reasons.

When the tracker cannot run because too few rows have a time stamp, the rate is null with the reason `resample-failed`. Before, three crossings in a stream with most stamps absent gave 3 /min.

The cost: a short recording with a confidence just under the limit loses the zero-crossing rate that it had. The limits of the new check come from synthetic signals only. No test measured the share of real windows that it refuses.
