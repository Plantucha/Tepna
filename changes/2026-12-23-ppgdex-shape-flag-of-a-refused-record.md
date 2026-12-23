---
bump: patch
type: fixed
brief: none
---

PpgDex no longer reports an interval-shape violation on a finger record that it refuses for no pulse contact. The beats of that record are noise, so the export writes null for the flag.
