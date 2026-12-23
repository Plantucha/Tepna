---
bump: major
type: fixed
brief: none
---

PulseDex no longer has `Energy`, `Focus`, `EFC Readiness` and `Focus Effic`. The first two had a fitted line on `rMSSD` and `SDNN`, with no source. The other two read them. The four leave the page and the guide. The fields `energy` and `focus` leave the export.

`Coherence`, the ANS values and `ABS` stay. The Welltory CSV keeps the columns `Energy(HRV)` and `Focus`, and their cells are empty. An old export with `energy` and `focus` still loads.
