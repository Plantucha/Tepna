---
bump: patch
type: fixed
---

OxyDex no longer counts absent seconds as measured ones (Tern B2, B3, B4).

The ceiling baseline gives no ceiling for a row whose window after an absent gap holds fewer than 60 measured samples. `detectODI` publishes the unjudged seconds and the reason. The ODI-1 rate divides by the measured seconds, not the row count. The CT90 covered seconds exclude the dwell of absent rows, which moves to the uncovered seconds.
