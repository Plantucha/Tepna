---
bump: patch
type: fixed
brief: none
---
The cross-night slope basis names the fit that gave a value.

- **Equal stamps:** when every recording has the same stamp, no rate per day exists. The basis said `day` beside two null rates. It now says `recording`, and the block gives the rate per recording.
- **The export:** over equal stamps the envelope now gives no trend label and no change. The new reason is `no-day-rate`. The reason `undated-item` stays for a series with an absent stamp.
- **MotionDex and CPAPDex without the envelope:** the posture metric and the ODI metric now count their own absent weights.
  The count is in `ownWeight.weightAbsentCount`. Before, such a weight took the floor value and the block gave no count.
