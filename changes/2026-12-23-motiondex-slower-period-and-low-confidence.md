---
bump: patch
type: fixed
brief: none
---
MotionDex no longer reads slow breathing as two times its rate, and an unsure tracker no longer gives a rate. This change removes the two limits that the change of 2026-12-22 named.

Slow breathing that is not a sine has a second harmonic. The band-pass removes the breath and keeps the harmonic, so 6 /min read 12. A new check compares the signal after one and after two periods, from 0.08 Hz up. A window that repeats much better after two periods has no rate, with the reason `slower-period`.

When the tracker ran and kept no window, the rate is null with the reason `low-confidence`. Before, a count of zero crossings replaced it. The card, the multi-night view and the Integrator name both reasons.

A count of zero crossings is never the rate now. Before, it was the rate when the tracker could not run. Noise of 20 s to 59 s then gave 20 to 30 /min. A strap that recorded 40 s of each minute gave a false 10 /min. The rate is now null. The reasons are `too-few-chest-rows`, `chest-stamps-absent`, `chest-stamps-not-increasing`, `span-shorter-than-window` and `no-recorded-window`.

A chest row with no time stamp is left out, and the other rows keep the rate. Before, one such row stopped the tracker for the whole night.

A chest recording with fewer than 4 rows in each second has no rate, with the reason `chest-rate-too-low`. Before, 1 or 2 rows in each second read a breath of 15 /min as 30.

That row rate is the median of the whole recording. A slow start does not refuse the fast hours after it, and the slow windows are not recording. The reason names absent time stamps only when they are the cause. The card names a lost sensor counter and an unknown length.

The cost: a recording shorter than one minute has no rate. A short recording with a confidence just under the limit loses the zero-crossing rate that it had. The limits of the new check come from synthetic signals only. No test measured the share of real windows that it refuses.
