---
bump: patch
type: fixed
brief: none
---

The CPAP spool sync refuses a cursor with no trailing Z (Tern batch 27, C3).

- The header promised that every ledger cursor keeps its trailing Z, but no code checked it.
- A start cursor with no Z now stops the pass before any pull. The start cursor is the last committed cursor, or `epoch_start`.
- A next address with no Z stops the pass before any part file or ledger line.
- The stop is `unzoned-cursor`, a protocol failure. The device stamps `…:SSZ` and `…:SS.sssZ` still pass.
