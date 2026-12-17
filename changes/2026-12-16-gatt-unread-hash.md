---
bump: patch
type: fixed
brief: GATT-HANDLE-MAP-2026-09-17-BRIEF.md
---

One failed read of the Database Hash no longer erases the stored hash of a device. The capture daemon keeps the record when the table is the same, and it logs no false change.
