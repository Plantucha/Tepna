---
bump: minor
type: fixed
brief: none
---

ECGDex no longer counts a heart-rate surge that lies beside a second with no usable heart rate. Before, noise could make surges: made-up records with no surge showed up to 132 in an hour.

- A surge leaves the count when such a second is near it. Near means from 30 s before its lowest point to 55 s after it. The hours lose the same seconds.
- If less than half of the recording is left, the index is absent and the page gives the reason. In the made-up noise records, half of the values that were right before are now absent too.
- The change of the surges over the night loses the same seconds in each third.
- The coupling outside the surges keeps a 5-minute window with no surge when at least half of it was read. A surge in the other part stays unseen. A window that keeps a surge still counts as a window with a surge.
- A gap with no beat counts as not read. So `plvBaseline` can also change in a recording that has a gap and no noise.
- These exported fields can change: `cvhrIndex`, `cvhrReason`, `cvhrEvents`, `cvhrHours`, `surgeEscalationPct`, `surgeEscalationReason`, `plvDuringSurges`, `plvBaseline` and the surges in `ganglior_events`.

The two limits come from made-up records only, and the guide says so. A record with a heart rate in each second and no gap keeps its values. No grade changes.
