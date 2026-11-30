---
bump: patch
type: changed
brief: none
---

Drive `storage_targets.confirm_night` over the real rsync binary and read the pair it returns, for a pushed night that carries the archive's own `.archived` marker. The gate must answer confirmed. A control file the remote lacks must make it answer unconfirmed.

Three tests covered the marker exclude of #6242 and none of them covered the composition. The contract test asks `rsync_argv`. The truth table replaces `_run` and feeds canned rsync text. The measurement test calls `rsync_argv` directly. A `confirm_night` that built its argv by hand, without the exclude, passes all three and holds every mirrored night for ever.

A hand plant measured it. The plant strips the exclude inside `confirm_night` and leaves `rsync_argv` whole: 20 tests pass and only the new one fails.

No source file changes.
