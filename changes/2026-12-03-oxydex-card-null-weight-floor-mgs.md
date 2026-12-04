---
bump: patch
type: fixed
---

The OxyDex trend card no longer gives a night with no stated coverage a full weight (Tern batch 58 IN-3).

`nightWeight` answers null for such a night, and `crossNight` reads a null weight as 1. An unmeasured night then outweighed a night measured at 20 %. The card now floors the null at 0.05, the envelope floor, as `crossNightBlock` already does.
