---
bump: major
type: fixed
brief: none
---

PulseDex no longer has the `Energy` and `Focus` estimates. Each one was a fitted line on `SDNN` and `rMSSD` of one record, with no source. They leave the page, the table and the export. `EFC Readiness` and `Focus Effic` read them, so they leave too.

`Coherence`, `ABS` and the SNS and PSNS balance do not read the removed values, so they stay.

An old export that holds the two values still loads. The Welltory CSV keeps its two columns, and their cells are empty. This change is for PulseDex only. HRVDex still shows the vendor values of a Welltory file.
