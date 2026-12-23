---
bump: patch
type: fixed
brief: none
---

The spool evidence assembler reads the completeness from the last row of each spool type. A ledger with one type that has data pending is now PARTIAL, and it was COMPLETE when a second type wrote the last line. The provenance names each type, and it counts the bytes of the last round of each start cursor beside the bytes of the store.
