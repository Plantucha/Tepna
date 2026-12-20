---
bump: minor
type: fixed
brief: none
---

**The movement index in MotionDex no longer follows the sample rate.** An epoch count is a sum over samples. So the same night at half the rate read half the movement.

Each count is now stated at 50 Hz. On 31 open wrist recordings, half of the rows gave an index 50 % lower before. They now give an index within 0.3 % in the median recording, and 8 % lower in the worst one.

A recording at 50 Hz keeps almost the same numbers. A recording at another rate changes: its activity counts and its movement index move with 50 Hz divided by its rate. The immobile share can also move, because it reads the same counts.

**MotionDex now names rows that are out of time order as the reason when they leave no covered epoch.** Before, it gave the reason `no-covered-epoch`. The new reason is `rows-out-of-time-order`.
