---
bump: patch
type: fixed
---

**The CPAP card walk keeps its counts when one listing fails, and it refuses a name or an address that leaves its place.** A night, DATALOG or SETTINGS listing that fails is now one entry in `errors`. A card that gives no root listing is an error as before. A listing footer that counts more entries than the rows that were read is an error. A size that is no number is an unknown size. The walk refuses a file name with a path separator and an address on a different host.
