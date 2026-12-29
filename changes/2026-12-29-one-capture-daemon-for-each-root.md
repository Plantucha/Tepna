---
bump: patch
type: fixed
brief: none
---

**A second copy of the capture daemon does not start.** Two copies connected to the same sensors and
wrote the same night. The second copy now stops at once, and its message says how to find the first one.

The lock ends with the process, so a crash or a power cut leaves nothing to clear. If the daemon cannot make
the lock, it gives a warning and records. A box with one daemon for each radio keeps both.
