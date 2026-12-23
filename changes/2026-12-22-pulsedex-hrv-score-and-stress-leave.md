---
bump: major
type: fixed
brief: none
---

PulseDex no longer has the `HRV Score` and the `Stress` value. Each one was a fitted line on `rMSSD` and `SDNN` of one record, with no source. They leave the page, the trend, the export and the cross-night view. `Cardiac CRS` and `Stress-Focus` read the `Stress` value, so they leave too.

The headline is now `rMSSD` with its badge and its reference band, and the page gives no training advice. The new headline is a decision of Tern (D5, #19931). It follows from the removal of the `HRV Score`.

`Recovery` and `Recov Index` were one ratio under two names. One entry stays: `rMSSD vs baseline`. It divides the `rMSSD` of the reading by the mean of the last 7 measurements in the log. It needs 3 measured rows. The chip `Recovery debt` is now `rMSSD under 90 % of the log mean`, because it counts exactly that.

PulseDex sends no `stress_peak` event. A short record with an `rMSSD` under 20 ms sends `hrv_drop`. An old export with `stress_peak` still loads. The Welltory CSV keeps its two columns, and their cells are empty.

This change is for PulseDex only. The removal of the HRV Score from ECGDex and PpgDex, and the end of its read in HRVDex, are later units. `Energy`, `Focus`, `EFC Readiness` and `Focus Effic` stay in this change.

The same pull request holds five other units, each with its own entry:

- one limit pair per metric
- the grade hold with its refusal text
- the periodic-breathing index over windows
- the slow swing in a short record
- the PulseDex rule in the cohort worker
