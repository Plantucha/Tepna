<!-- SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
nodes: []
---
The capture host stamps its daemon start before the first runner opens a file, and the night reader compares starts and files at the same resolution, so the first files of a run belong to that run. The GPS zone check compares two zones on each day of the year. The last log line of a forced exit names the files that lose their buffered rows.
