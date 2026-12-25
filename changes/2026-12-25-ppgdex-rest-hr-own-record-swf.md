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
- A record with no pulse rate names its reason: `no pulse rate`.
- The VO₂max tile takes no colour. Its limits of 45 and 38 had no source.
- An entered rate prints as "Rest HR · your entry" on the hero. It printed as "Pulse HR".
- pNN50 takes no colour with no value, and none on a refused, a short or a low-confidence record.
- An absent perfusion index takes no amber.
- A record with no pulse rate names the cause below the pulse-rate tile.
- With no estimate, the VO₂max tile names the input that is absent.
