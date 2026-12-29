---
bump: patch
type: fixed
brief: none
---
Damaged data of the ring is visible in `capture-host`.

- `parse_dat.py` keeps a second with no reading inside a finished file as a blank row. Before, the first `FF FF` record ended the file, and the rest of the night was lost to the reader.
- A file with no trailer still ends at that record. The tool now prints how many later records look like readings.
- `o2ring.py` tests the inverted command byte, the stated length and the check byte of each USB reply. It refuses a damaged reply and prints which check failed.
- A live accelerometer or two-channel reply that holds fewer samples than it declares has a count. The log names it at the end of the session.
