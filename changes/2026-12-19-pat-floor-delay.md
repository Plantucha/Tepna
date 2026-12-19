---
bump: minor
type: added
brief: RADIO-DELAY-FLOOR-2026-11-03-BRIEF.md
---

Add `tools/pat-floor-delay.mjs`. It puts H10 R peaks and Verity pulse feet on one host clock through the radio delay floor of each device.

Over 46 nights of one sleeper, the delay from R peak to pulse foot moved by a median of 8 ms between nights. The offset between the two device counters moved by 2593 ms over the same nights.

The delay follows the RR interval inside a night in 41 of 47 connection pairs, and it follows RR between nights too.

Inside the night, all 364 hours held an IQR of 60 ms or less. A control that pairs each beat with a foot 37 beats later met that limit in no hour.

The same run compares two ways to time an R peak. The counter of the H10 holds the delay on 46 of 46 nights. The index axis `t0 + i/fs` holds it on 6, and it walks by a median of 554 ms inside a night.

`tools/pat-floor-offset.mjs` now reads `UNKNOWN` when it compares its floor offset with the beat offset of `tools/pat-host-offset.mjs`. The two offsets use different frames.
