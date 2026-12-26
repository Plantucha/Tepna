---
bump: patch
type: fixed
brief: none
---

**The longitudinal view does not count 0 readings left out for a date that it stored before it counted them.**

A row from an older version has no count of the readings that the view leaves out. The view now keeps that count as `null`. The trend card counts only the known dates, and it shows a chip with the number of dates whose count is not known. The grid says "not known" on such a day. A new reading on the same date gives a known count again (AL-1, Tern #26018).
