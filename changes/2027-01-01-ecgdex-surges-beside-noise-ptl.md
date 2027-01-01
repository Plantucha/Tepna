---
bump: minor
type: fixed
brief: none
---

ECGDex no longer counts a heart-rate surge that lies beside a second with no usable heart rate. Before, noise could make surges: made-up records with no surge showed up to 132 in an hour.

- A surge leaves the count when such a second is near it. Near means from 30 s before its lowest point to 55 s after it. The hours lose the same seconds.
- If less than half of the recording is left, the index is absent and the page gives the reason. In the made-up noise records, half of the values that were right before are now absent too.
- The change of the surges over the night loses the same seconds in each third.
- The coupling outside the surges leaves out each 5-minute window that lost seconds and shows no surge. A window that keeps a surge still counts as a window with a surge.
- These exported fields can change: `cvhrIndex`, `cvhrReason`, `cvhrEvents`, `cvhrHours`, `surgeEscalationPct`, `surgeEscalationReason`, `plvDuringSurges`, `plvBaseline` and the surges in `ganglior_events`.

The two limits come from made-up records only, and the guide says so. A record with a heart rate in each second keeps its values. No grade changes.
