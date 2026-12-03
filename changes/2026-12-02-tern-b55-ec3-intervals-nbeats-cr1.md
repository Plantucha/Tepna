---
bump: patch
type: fixed
brief: none
---

The ECGDex summary export now carries `nBeats` in `morphology.intervals`. It is the count of beats behind the median template. A template of 8 beats no longer looks like one of 808. An absent count is null (Tern batch 55, B3).
