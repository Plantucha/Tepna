---
bump: patch
type: fixed
brief: VIGIL-AUTO-UPDATE-2026-08-04-BRIEF.md
---

**The updater of the capture box now lets git finish the clean-up of its store.**

- Git started the clean-up as a detached process, and systemd killed it when the update ended. So loose objects could grow with no limit.
- The hourly run now does the clean-up as its last step, and only when the box is idle. It has a limit of 180 s.
- A clean-up that does not finish gives a warning, not a failed run. The next try comes after a week.
