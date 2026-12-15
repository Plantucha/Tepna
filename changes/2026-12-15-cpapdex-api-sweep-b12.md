---
bump: patch
type: fixed
brief: RESIDUE.md
---
CPAPDex keeps two absences visible (API sweep B12).
The night breath rate pools a session's count and mask-on seconds together, and `breathRateUnpairedSessions` counts the sessions it left out.
An SA2 set with no SpO2 channel now reports a null coverage, and an empty channel keeps its measured 0.
