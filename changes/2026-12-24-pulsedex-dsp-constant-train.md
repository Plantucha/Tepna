---
bump: patch
type: fixed
brief: none
---

PulseDex: `computeResult` refuses Energy, Focus and Coherence on a constant train, as the page does. The scores are null when the SDNN or the rMSSD that they read is 0, and `scoreReason` is `constant-train`. Before this change, Coherence was null with no reason on this road, and the variability rows keep their measured zero.
