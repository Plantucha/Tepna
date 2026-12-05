---
bump: patch
type: fixed
brief: none
---

An OxyDex export that reloads in summary mode now keeps `nSpo2`, the count of rows with a measured SpO2 (Tern batch 56 B5). `processNight` publishes `nSpo2` beside the row count `n`, and every rate in the stats block divides by it. `parseJSONL` dropped it, so the T-index fallback rebuilt T95 and T90 seconds over every row, absences included. A night with 3600 rows and 2880 measured therefore gave 900 s of T95 in place of 720 s.

The import now carries `nSpo2`, and null when the export has none. The T-index fallback uses `nSpo2` first, then `n`, then the wall duration. `tIdxBasis` reads `measured-samples` for the new first basis. Only the embedded code hashes moved in the six OxyDex goldens.
