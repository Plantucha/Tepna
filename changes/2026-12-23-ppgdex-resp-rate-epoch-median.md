---
bump: minor
type: changed
brief: none
---

Publish the PpgDex breathing rate as the median of the 5-min epoch rates. A record with fewer than 12 epochs that have a rate publishes no rate, and the export names the reason. The count of epochs is in `respRateEpochs`, and the whole-record peak stays in `wholeRecordRespRate`.
