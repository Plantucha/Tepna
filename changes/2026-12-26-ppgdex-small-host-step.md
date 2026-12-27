---
bump: patch
type: fixed
---

**PpgDex keeps the right place after a small step of the host clock.** The box writes a seam row only for a step over 60 s, so a host clock that went back 50 s left no row. At the next device step, the axis ran back 50 s, and the seam landed 50 s early.

The parser now counts each step back of the host stamps of more than 1 s. The seam reader takes the place of a seam from the axis that the parser made, so the two cannot disagree.

**Limits:** host steps back of 1 s or less are not counted, and their sum stays in the axis. When the host axis takes up some small steps back before a large host step, that seam can be late. In a made-up record with two steps of 50 s, it is 33 s late, and it was correct before.
