---
bump: patch
type: fixed
brief: none
---
The PpgDex motion gate now sees a shake across gravity. It read the size of the acceleration vector, so 300 mg on X with gravity on Z rejected no beat. Each axis now has its own slow baseline, and the gate reads the size of the difference from it. On each of three still nights, the share of rejected beats stayed inside the line that the test set before the read.

Sensor noise now adds over three axes. On a still arm with ±15 mg of made-up noise, the beat quality falls from 0.93 to 0.90. The stricter motion limit of `hfRobustLowMotion` now closes at a lower noise on a still wrist, so that value is null more often.
