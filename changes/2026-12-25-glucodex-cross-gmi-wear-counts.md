---
bump: patch
type: fixed
---

GlucoDex cross-night block: the GMI wear list follows the series, and its counts say what they count.

- The list `gmiDays` now has the order of the series: dated rows by their stamp, undated rows last.
- The count of short rows is a count of day rows. Its key is now `gmiShortDays`, not `gmiShortRecords`.
- A new key `gmiUnknownDays` counts the rows with no wear length. The label `gmiLabel` does not change.
- A null row no longer stops the block. The block counts it as a row with no value.
- No page reads these keys today. The GlucoDex export fixtures move, because the key name is in the export.

The header of `glucodex-cross.js` now states the weight of a day with no measured cadence in the envelope. That weight is the floor of 0.05, not the full weight. Comment only.
