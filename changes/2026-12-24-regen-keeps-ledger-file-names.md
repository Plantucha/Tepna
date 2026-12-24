---
bump: patch
type: fixed
brief: none
---

The fixture regenerator writes the correct file name into each row of a sidecar ledger. It kept the old name by the position of the row. One new row therefore gave each later row the name of its neighbour, and `--check` reported no change. The merge now takes the new name in a ledger row, and the check compares it. The name of the input file stays volatile.

The generator of the paired ECG night compares two exports with the same rule. It kept the old file when only a name in the ledger changed, and its `--check` reported a match.
