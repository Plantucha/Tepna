---
bump: patch
type: fixed
nodes: [PAT]
---

The PAT pages give a beat the correct clock offset at a step of the host clock. Before, the beats of the first 5 s after a step took the offset from before it. A stretch with too few packets for an offset now gives no time to its beats.

The page says when it did not measure the artifact seconds of the ECG, and gives the reason. Before, it showed such a record as examined, with no artifact.

A beat time that is not a number now gives a refusal that names the time. Before, one such time in the middle of a night removed the beats after it with no message.
