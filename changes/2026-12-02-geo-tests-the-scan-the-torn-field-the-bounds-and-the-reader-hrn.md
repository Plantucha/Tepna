---
bump: patch
type: changed
brief: none
---

Four tests for `capture-host/geo.py`, from Tern batch 43 unit M8. Tests only: `capture-host/tests/test_geo.py`, and no source change.

- F2: a no-fix sentence first in a batch does not end the scan. A receiver sends no-fix sentences after power-up, so this shape is the common one. The batch of the old test holds nothing usable at all. A scan that stopped at the first rejection read as correct there.
- F3: a torn coordinate field gives an absent coordinate, never an exception. Three clauses of the guard get a case each. A field shorter than its degrees. Minutes torn mid-digit. A hemisphere outside N, S, E and W.
- The two acceptance bounds hold the value that sits on them. `usable` takes 4 satellites and an HDOP of 5.0. It refuses 3 satellites, and it refuses an HDOP of 5.01.
- `session_elevation` hands the reader the port, the baud and the read window from config. The test reads the call. Every other test here passes a reader that swallows its arguments.

Nine hand plants each turn only the new test red, with the other tests deselected.
