---
bump: patch
type: fixed
---

**MotionDex keeps the right place after a small step of the host clock.** The box writes a seam row only for a step over 60 s, so a host clock that went back 50 s left no row. At the next device step, the axis ran back 50 s, and the seam landed 50 s early.

The parser now counts each step back of the host stamps of more than 1 s. The seam reader takes the place of a seam from the axis that the parser made, so the two cannot disagree.

**Limits:** host steps back of 1 s or less are not counted, and their sum stays in the axis. When the two clocks step back together in one row, the parser reads rows out of order. A seam in that row can then land late. After host steps of 50 s back and 90 s forward, one made-up record has its seam 3.8 s early. It was correct before.
