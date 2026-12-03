---
bump: patch
type: added
brief: CPAP-CLOCK-NO-HOST-2026-12-02-BRIEF.md
---

Answer unit 3 of the no-host clock study, as a refusal with its bound. The O2Ring writes the arrival
sidecar the unit wanted, and its device column is not a clock: the value steps by exactly one second,
so `DexClock.hostAxis` reads `deviceDrawn: true` on 117 of the 119 well-sampled sessions it accepted.
So there is no corrected axis to re-run methods B and C on.

The unit's own first item named the wrong field. `independent` reports whether the host column carried
information, and it reads `true` on all 119. The brief now names `deviceDrawn` and says why.

The shared bias does not fall away. It is −47.5 s and −19.9 s. The lag's spread is 15.5 ms at the
median over 97 ring streams, and the ring's own clock readback sits −0.9 s from the host at the
per-night median over 750 nights.
