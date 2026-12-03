---
bump: minor
type: added
brief: none
---
The EEGDex export now states when the EDF file is cut. Its `quality` block carries `truncated`, `recordsRead` and `numRecords`, and a frame that declares no flag reads `null`. The `quality` block also carries `tailSec`, the span after the last whole epoch.

Each exported hypnogram row carries its `epoch` index and its `absentReason`. The `sleep` block carries the `absentReasons` tally and `scoredEpochs`. All the fields are new keys, and no existing value moves.
