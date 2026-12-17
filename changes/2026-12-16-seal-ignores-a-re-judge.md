---
bump: patch
type: fixed
brief: CAPTURE-NIGHT-SEAL-2026-09-21-BRIEF.md
---

The capture box no longer writes a new seal for an old night each time a deploy re-judges it. The seal now compares captured files, and a box record counts by its presence. The signed close time is the newest captured file, not a later verdict.
