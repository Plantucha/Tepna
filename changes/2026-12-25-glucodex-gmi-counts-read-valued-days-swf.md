---
bump: patch
type: fixed
brief: none
---
GlucoDex: the short-record count of the GMI trend reads only the days with a GMI value.

- A day with no GMI value is not in the trend. Its days of wear no longer count as a short day. They no longer set the label "GMI (under 14 d)".
- The count of days with an unknown wear length follows the same rule.
- The list `gmiDays` keeps its order and its length.
