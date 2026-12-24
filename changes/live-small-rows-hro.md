---
bump: patch
type: fixed
brief: none
---

**Three live values were wrong in special cases, and each now agrees with its input.**

- The presence scan of the ring listens for 10 s and rests for 50 s. The rest counted as silence, so two empty windows made a ring absent. The scan loop now takes the rest out, and the limit of 90 s is 90 s of listening. A ring that leaves becomes absent after about nine minutes. The feature is not armed on the box.
- After a forward step of the device clock, the live rate fell to almost 0 Hz. The card showed `weak`. The rate now comes from the arrival times until the step leaves the window of 5 s. A step below 5 s stays invisible.
- The battery card used the lowest level of the last hour as the last level. After a charge in that hour, the change over 24 h was too low. The change now compares two readings. The points of the graph stay the lowest level of each hour.
