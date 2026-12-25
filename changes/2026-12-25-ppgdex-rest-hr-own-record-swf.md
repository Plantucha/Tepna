---
bump: patch
type: fixed
brief: none
---
PpgDex: the rate of a record is its own, and only an entry reads as entered.

- The second record showed the rate and the VO₂max of the first one. The order is now: the entry, this record, a rate from an earlier record.
- A rate from an earlier record says so on the hero and on the VO₂max tile.
- A VO₂max estimate of the app no longer shows as an entered ground truth. In the export, `rhr` and `vo2gt` of the profile hold a manual entry only.
- The export has two new fields: `restingHRBasis` and `restingHRHoldReason`.
