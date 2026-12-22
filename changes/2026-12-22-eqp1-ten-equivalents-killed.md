---
bump: patch
type: fixed
brief: none
---

Six new capture-host tests kill ten mutants that the survivor ledger held as equivalent. Nine are in `nightqc.py` and one is in `loss_audit.py`. Four tests read `file_last_row_floating_s`. They pin the size of its tail read, a row at the edge of that read, a commented stamp and a stamp with a space. One test pins the UTF-8 read of the STARTS sidecar. One more test pins that a column named `HR [bpm]X` is not the `HR [bpm]` column. No program behavior changes.
