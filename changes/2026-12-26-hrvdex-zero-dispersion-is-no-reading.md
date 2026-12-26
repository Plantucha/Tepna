---
bump: patch
type: fixed
brief: none
---

HRVDex now treats an rMSSD or SDNN of 0 as no reading in the columns of one row. Its rolling windows and its page already did. Ten columns, VEI and SD1 among them, showed a real 0 for such a row. They are now blank.

The export gives null for the SD1 or SD2 that the 0 removes. The new key `dispersionReason` on each measurement says `zero-dispersion`, or null when neither cell is 0. The raw cells do not change.

No real export with such a row is known.
