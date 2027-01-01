---
bump: patch
type: fixed
brief: none
date: 2027-01-01
---

**The pulse-arrival tools put the mark of a wide extra beat on its main wave.** These tools can place each R peak
between two samples. For that step they used an older rule, so a wide extra beat with a deep second wave got its
mark on the wrong wave. In a made-up record the mark was 80 ms off, and it is now about 20 ms off. The usual beats do
not move.

The window oracle and the posture tool use this step. Their figures can move on a night with wide extra
beats, and nobody ran a night again for this change. The apps did not have this fault.
