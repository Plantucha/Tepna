---
bump: patch
type: fixed
---
ECGDex: the interval across a clock step no longer counts as a heartbeat.

A clock step has no elapsed time across it, so the interval there is not a measurement. The mean and the spread left it out before. The multiscale entropy, DFA, the sample entropy, the Poincaré plot and the bands of a short record still used it.

- That interval is out of all of these figures now. A mark at the join stops a pair across it.
- The deceleration and acceleration capacities and the fragmentation leave it out too. They also leave out the first slot, which is a copy of the first interval.
- When a clock step takes each interval, the band rows name the clock step as the reason.
- The bands and their peaks are empty when a clock step lies inside the time that they read. The reason is `clock-seam`. A 5-min window with no clock step keeps its bands.
- The 5-min window of a short record leaves out the first slot too.
