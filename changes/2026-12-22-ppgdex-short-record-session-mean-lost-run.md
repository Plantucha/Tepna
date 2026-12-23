---
bump: patch
type: fixed
brief: none
---

PpgDex gives no grade to a record under 5 minutes: each value stays, and the note says "needs ≥5 min". Only a record of 5 minutes or more, with no low-confidence flag and a rate from 40 to 100 bpm, publishes a resting rate. In each other case the VO₂max tile says that the value is from the session mean. SDNN takes no grade under the low-confidence flag, or when no epoch passed a quality gate and the record has no rMSSD. The perfusion index leaves out each run where all channels are at the floor: a synthetic record read 2.28 %, and now reads 0.22 %. The duration names the edge-settle cut, for example "21.2 of 30 min analysed".
