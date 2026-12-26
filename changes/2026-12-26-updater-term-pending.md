---
bump: patch
type: fixed
brief: VIGIL-AUTO-UPDATE-2026-08-04-BRIEF.md
---

**The updater of the capture box reads a run that systemd stops as a failure, and the 2-minute tick no longer restarts onto a checkout that the hourly run refuses.**

- A run that hangs to its time limit now counts in the failure streak. Before, it counted as nothing, or it sent the "recovered" alert.
- The 2-minute tick does nothing while the checkout is on another branch, or has uncommitted changes. It says why, one time for each state.
