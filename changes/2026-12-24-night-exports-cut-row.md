---
bump: patch
type: fixed
brief: none
---

A kill or a power loss can cut the last row of a stream file through its value. The night exports then read the part as a full value: an R-R interval of 812 ms became 8 ms. Now a last row with no line end is no row, and the count of absent or unreadable rows includes it. This holds for the EDF+, XDF, BIDS, Open mHealth and FHIR exports.

`night_edf.py` and `night_xdf.py` now refuse an output folder inside the night folder, as the other three exports do.
