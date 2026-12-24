---
bump: minor
type: changed
brief: none
---

Publish the PpgDex breathing rate as the median of the 5-min epoch rates. A record with fewer than 3 epochs that have a rate publishes no rate, and the export names the reason. From 3 to 11 such epochs the rate stands, and `respRateNote` says that it rests on few epochs. The count of epochs is in `respRateEpochs`, and the whole-record peak stays in `wholeRecordRespRate`.

The export also gives `respRateEpochsOf`, the count of the epochs that exist, beside a rate and beside a null. A window that a dropout emptied makes no epoch, and `recording.coverage` holds that lost time. For one record, the rate of this version and the rate of the last version can differ. The quantity is the same, and the estimator is new. A short record keeps its rate, because only a discontinuity refuses.

A finger record with no pulse contact now publishes no band power and no breathing rate. The export names `no-pulse-contact` as the reason, and the two counts of epochs stay. The two trend captions of the page name the whole-record value or the median, and they say "no pulse contact" for a refused record. The y labels of a chart get decimals when the range is small.

In such a record, each epoch with a perfusion index below the contact limit gives null for its values and names the reason in `contactReason`. DFA alpha 1, the sample entropy and the amplitude shares of that record are also null with the reason. An epoch at or above the limit keeps its values. The CVHR index, its count and the SDNN index of that record are null with the reason. Its events have no `hrv_drop` and no `autonomic_surge`. The interval series `timeseries.ppi` of that record is empty, with `n` 0 and the reason.
