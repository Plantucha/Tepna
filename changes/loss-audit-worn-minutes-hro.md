---
bump: patch
type: fixed
brief: SOLID-NIGHT-2026-09-23-BRIEF.md
---

**The loss audit reports worn minutes with no recorded evidence, and such minutes can hold a night at UNKNOWN.**

- A night at or below the loss limit is UNKNOWN when these minutes could put it above the limit.
- The audit window now includes the time in which a late cause can arrive.
- The cause in the verdict comes from the device with the most worn minutes lost.
