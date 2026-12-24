---
bump: patch
type: fixed
---

**The updater can now send its phone alert, and a late unit install restarts the daemon.** The box runs a short tick every 2 minutes between the hourly updates. That tick exits 0 and cleared the failure count, so the count never reached 2 and no alert was sent. Now only a full run clears the count. A run that finds the lock busy, or that holds its pull for a fold, changes nothing.

An install can fail on the tick that restarts the daemon and work on a later tick. The daemon then kept its old unit settings with no message. The updater now records that debt and restarts the daemon when the box is idle.
