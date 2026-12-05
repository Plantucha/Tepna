---
bump: patch
type: fixed
brief: none
---

# A HRVDex trend chart leaves a gap on a day with no session

The trend charts built one label per session row, and the canvas places a point by its index. A day with no
session closed up. Sessions on Nov 1, Nov 2 and Nov 20 drew the same path as Nov 1, Nov 2 and Nov 3.

`hrvDayAxis` now puts one placeholder row on each calendar day between two sessions. Every numeric field of
a placeholder is NaN, and the stroke already breaks on a non-finite value. The scatter charts and the
monthly high-stress bars still read the session rows, so a placeholder adds no point and no day to them.
This is a render change only: no export value moves.
