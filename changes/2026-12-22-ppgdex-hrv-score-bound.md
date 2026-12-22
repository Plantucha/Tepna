---
bump: patch
type: fixed
brief: none
---

PpgDex now gives no HRV score for an rMSSD above 250 ms, and the page names the reason. Such a value comes from artifact, but the score read 100, "Primed". ECGDex already has the same limit. An rMSSD of 0 also gives no score.
