---
bump: patch
type: fixed
brief: none
---
ECGDex withholds a PR whose P onset never reached baseline, and no longer publishes the search span as the QRS width of a zero-energy window. MotionDex sorts an undated session last in the legacy cross fallback, and a refused host axis no longer reads as `device+host`.
