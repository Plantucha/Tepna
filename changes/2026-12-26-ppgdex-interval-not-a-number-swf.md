---
bump: patch
type: fixed
brief: none
---

Three PpgDex interval functions now refuse a series that holds an interval that is not a number. They give null with the reason `non-finite-interval`. Before, one gave a CVHR index of 0, one gave NaN, and one blamed a short span. No recording file is known to reach this state.
