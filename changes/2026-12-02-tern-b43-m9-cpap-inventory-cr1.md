---
bump: patch
type: changed
brief: none
---

Tests pin `cpap_inventory.py` by value (Tern batch 43, rows F12-F18). Two nights with an unconsulted absence give two records. The tests read the record keys, the result keys and the journal keys by name. They also pin `by_state` with two nights in one state and the calendar bounds. Only the test file changed.
