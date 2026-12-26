---
bump: patch
type: fixed
brief: none
---

The T-wave alternans figure of ECGDex keeps its size when a beat leaves the train. Two running averages take alternate beats. The turn went to the next used beat, so a beat that was left out could swap the two averages, and a true alternans cancelled. On made-up beats with a true 60 µV, one ectopic beat in 21 gave 13 µV.

The turn now moves by the time since the last used beat. That time is the sum of the beat intervals, so it also counts the time of samples that the strap lost. An absent interval starts both averages again. A gap of more than 3 beats makes that count uncertain, so both averages start again.

The figure comes from the last stretch of 40 used beats or more, and `nBeats` counts that stretch. With no such stretch, `twa` and `tWaveAlternans.uv` are null and `tWaveAlternans.reason` names the cause. The figure in an export can change for a record with ectopic beats or gaps.
