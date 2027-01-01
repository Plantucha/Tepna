---
bump: patch
type: fixed
date: 2027-01-01
---

MotionDex no longer gives a clock rate when the two clocks move apart by more than one second at one place. A step of a clock or a long pause does this, and the rate then read the step as a drift. The rate is now empty, and the page and the export name the cause.

When such a step is near the start or the end of the file, the rate stays. Only the rate between the first and the last row is empty, with its own reason.
