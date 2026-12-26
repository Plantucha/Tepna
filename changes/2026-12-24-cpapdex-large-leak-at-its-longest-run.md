---
bump: patch
type: fixed
---

CPAPDex: a large-leak event now stands at the leak, not at the start of the session.

- The DSP finds each run of mask-on leak samples above 24 L/min. A sample with no value or a mask-off sample ends a run.
- A time gap between two records of an `EDF+D` file also ends a run. Each run after the gap has its true time. If the record times are not readable, the session gives a reason and no runs.
- The mask can come from a second file. If the time gaps of the two files differ, no leak sample pairs with the mask. The session then has no leak share, no leak percentiles and no runs. It gives the reason.
- The event writer gives one event for each session over 1 %, at the onset of its longest run. The `meta` holds the number of runs and their total seconds. It also holds the length of the longest run.
- A session whose runs are unknown keeps its event, with no stamp and a named reason.
- The share is the share of the session, so its key is now `pctSession`. The review timeline still reads `pctNight` from an older export.
