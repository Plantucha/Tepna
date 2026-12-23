---
bump: patch
type: fixed
brief: none
---

Six faults of capture-host have a repair.

**An alert that did not arrive.** A failed post closed the repeat window of its alert, for up to hours. Now the next try waits 300 seconds. A delivered alert keeps its full window.

**The limits of the CPAP card read.** `max_run_sec`, `timeout_sec` and `retries` now refuse by name when the value is no number. Before, a word there restarted the task again and again, and no alert named the key. The manual pull gives the same reason and no error 500.

**A torn header.** A crash can keep the comment line of a capture file and tear its column names. The resume now writes the names. Six kinds of file have the repair: the ring lifecycle log, the ring optical stream and four sidecars.

**A CPAP recorder that starts during a mask pause.** The recorder named the end of that pause as the start of the therapy. When the flow signal starts more than 60 seconds after the therapy row, the therapy row is now the start. The new field `zle_start_lag_s` holds the distance. No count of the usual distance exists, so the limit of 60 seconds is a choice.

**A clock log that did not open.** The loss audit skipped such a log, and a file boundary could then move by one hour. Now each boundary of that night has the reason `clock-log-unreadable` and no length. The night verdict counts these boundaries for each device, so its loss is a lower limit.

**A strike cooldown that a storm hold ended sooner.** Three failed pulls keep the automatic pollers of the ring silent for an hour. A restart-storm hold with an earlier end wrote its own deadline over that hour. Now the later deadline and the strikes stay. The live capture goes on at the end of the hold, as before.
