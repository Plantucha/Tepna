---
bump: patch
type: fixed
brief: none
---

PulseDex no longer has the `HRV Score` and the `Stress` value. Each one was a fitted line on `rMSSD` and `SDNN` of one record, with no source. They leave the page, the trend, the export and the cross-night view. The headline is now `rMSSD` with its badge and its reference band, and the page gives no training advice.

`Recovery` and `Recov Index` were one ratio under two names. One entry stays: `rMSSD vs baseline`. It divides the `rMSSD` of the reading by the mean of the last 7 measurements in the log. It needs 3 measured rows.

PulseDex sends no `stress_peak` event. A short record with an `rMSSD` under 20 ms sends `hrv_drop`. An old export with `stress_peak` still loads. The Welltory CSV keeps its two columns, and their cells are empty.
