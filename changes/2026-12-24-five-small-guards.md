---
bump: patch
type: fixed
brief: none
---

Close four small gaps in PpgDex and in the cross-night engine of eight nodes.

PpgDex prints a length from its minutes when a record has no seconds, not "NaN h". The perfusion index reads the steady level and the pulse over one span.

The cross-night engine gives no coefficient of variation for a series that goes below 0, because its mean can be near 0. A weight below 0 counts as 0, so the mean stays inside its values.
