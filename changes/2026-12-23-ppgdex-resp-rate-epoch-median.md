---
bump: minor
type: changed
brief: none
---

Publish the PpgDex breathing rate as the median of the 5-min epoch rates. A record with fewer than 3 epochs that have a rate publishes no rate, and the export names the reason. From 3 to 11 such epochs the rate stands, and `respRateNote` says that it rests on few epochs. The count of epochs is in `respRateEpochs`, and the whole-record peak stays in `wholeRecordRespRate`.

The export also gives `respRateEpochsOf`, the count of the epochs that exist, beside a rate and beside a null. A window that a dropout emptied makes no epoch, and `recording.coverage` holds that lost time. For one record, the rate of this version and the rate of the last version can differ. The quantity is the same, and the estimator is new. A short record keeps its rate, because only a discontinuity refuses.
