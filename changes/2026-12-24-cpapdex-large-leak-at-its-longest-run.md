---
bump: patch
type: fixed
---

CPAPDex: a large-leak event now stands at the leak, not at the start of the session.

- The DSP finds each run of mask-on leak samples above 24 L/min. A sample with no value or a mask-off sample ends a run.
- The event writer gives one event for each session over 1 %, at the onset of its longest run. The `meta` holds the number of runs, their total seconds and the length of the longest run.
- A session whose runs are unknown keeps its event, with no stamp and a named reason.
- The share is the share of the session, so its key is now `pctSession`. The review timeline still reads `pctNight` from an older export.
