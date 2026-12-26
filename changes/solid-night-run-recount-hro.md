---
bump: patch
type: fixed
brief: none
---

`capture-host`: the count of consecutive solid nights in the newest verdict stays correct after a new judgement
of an older night. The batch judges the newest night first, so an older verdict that changed after it left the
count old until the next night. The batch now counts it again at its end, and `result.run.recounted_at` gives the
time. The judgement of the newest night does not change.
