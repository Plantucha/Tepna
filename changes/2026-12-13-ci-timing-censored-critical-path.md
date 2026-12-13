---
bump: patch
type: fixed
brief: RESIDUE.md
---
The ci-timing report now marks a censored critical path (Shrike 512). A run that holds a cancelled job shows a critical path of at least its real length, because the cancelled job stopped early. Before, the p50, p90 and max carried no mark, and the cadence sentence read them as real durations.

Now each figure carries a `≥` when such a run is in the sample. The run count and the censored count sit beside the figures. A lower-bound p90 under the cadence no longer claims that a PR is inside it.

The per-job p50 and p90 carry the `≥` too. A cancelled job no longer counts in the fail rate. A backwards stamp no longer enters the critical path. A wait p50 over fewer rows now shows its own count.
