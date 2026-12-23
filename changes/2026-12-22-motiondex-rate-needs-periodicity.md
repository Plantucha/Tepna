---
bump: patch
type: fixed
brief: none
---
MotionDex publishes a breathing rate only when the chest signal repeats. Noise alone read 18 /min, a pause kept a rate, and sine-shaped breathing at 6 to 9 /min read 17 to 19. Each of these now has no rate, with the reason `no-periodicity`. The effort amplitude no longer falls at a higher rate. The floor for effort is now 0.006 g behind the flat filter. This asks for the same movement at 15 to 20 /min as before.

The effort amplitude is about 1.5 times larger than before at 15 to 20 /min. Do not compare it with an older export. No test measured the share of real windows that the gate refuses.

Two limits stay:

- Slow breathing that is not a pure sine can still read as two times its true rate. At 6 /min, a second harmonic of 20 % gives 12.
- When the tracker abstains on low confidence alone, the zero-crossing estimate can still give a rate. This occurs most often in a recording of 60 s.

A recording gives a rate only when more than one third of its judged windows repeat. If not, all its windows have no rate, and `windowsWithheld` gives the count. A few windows of noise repeat by chance, and one of them gave a rate to a full recording. The cost: a recording with weak or irregular breathing, or with breathing in only part of it, can have no rate.
