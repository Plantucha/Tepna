---
bump: patch
type: fixed
brief: none
---

The OxyDex CSV and JSON exports count the confirmed apnea over the desaturations that the paired ECG covered.

- The CSV cell divided the confirmed count by each desaturation of the night. The percent beside it used the covered ones only. A pairing whose ECG covered no desaturation read `0 / 12`, the same as a covered night with no apnea. A pairing that covered 4 of 12 read `3 / 12 (75%)`.
- The cell now divides by the covered count, as the card does. If the ECG covered no desaturation, the cell gives the reason and no fraction. It does the same if the ECG has no usable window. A count at or below chance says so.
- The CSV has two new lines: the covered count and the count of the whole night.
- The JSON block `confirmedApnea` has a new key, `coveredDesaturations`. The keys `desaturations` and `pct` keep their names and values.
