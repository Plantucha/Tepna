---
bump: patch
type: fixed
brief: none
---

Exclude the archive's own `.archived` marker from every rsync that `storage_targets.rsync_argv` builds. The archive writes that marker inside the night directory. It writes it after the dry-run that verified the push, so the remote cannot hold it.

`confirm_night` ran its dry-run over the same source. It read the marker as a pending transfer, and the retention gate then held the night for ever.

The exclude covers the push, the verify and the confirm. The three callers share one argv, and that is what hid the defect. A real-rsync test proves that a pushed night with its marker reads as matching. A control file proves the exclude did not blind the gate.
