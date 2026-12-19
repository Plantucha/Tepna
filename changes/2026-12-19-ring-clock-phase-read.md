---
bump: patch
type: added
brief: SIGNAL-QUALITY-TABLE-2026-11-14-BRIEF.md
---

The capture-host reads the ring clock once more every 10 minutes, at a point of the second that moves each time. The ring states whole seconds, so reads at one fixed point say little about its rate.

The new row is `phase` in `_RTCLOG.csv`. It carries the offset to 1 ms and the round trip in a new last column, `rtt_ms`. The true offset lies between the logged value and that value plus 1 s plus the round trip.

In simulation, 6.3 h of these rows bound the rate of the ring to 10 to 16 ppm. The old rows bound it to 40 to 50 ppm.

The read sends one 60-byte frame in idle time, so the vitals polls keep their period. It changes no status, no sync stamp and no reset check.
