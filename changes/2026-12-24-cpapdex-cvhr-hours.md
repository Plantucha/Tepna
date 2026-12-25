---
bump: minor
type: added
brief: none
---

CPAPDex shows the hours behind the CVHR index of an ECGDex export.

ECGDex states the hours in use beside its index, and CPAPDex did not read them. An index from a part of the night thus looked like an index of the full night. The cross-node tile now reads, for example, "over 2.2 h in use". The index does not change. An export that states no hours reads as before, and a refused index shows no hours.
