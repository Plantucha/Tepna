---
bump: patch
type: fixed
brief: none
---
MotionDex publishes a breathing rate only when the chest signal repeats. Noise alone read 18 /min, a pause kept a rate, and a true rate of 6 to 9 /min read 17 to 19. Each of these now has no rate, with the reason `no-periodicity`. The effort amplitude no longer falls at a higher rate. The floor for effort is now 0.006 g behind the flat filter. This asks for the same movement at 15 to 20 /min as before.

The effort amplitude is about 1.5 times larger than before at 15 to 20 /min. Do not compare it with an older export. No test measured the share of real windows that the gate refuses.
