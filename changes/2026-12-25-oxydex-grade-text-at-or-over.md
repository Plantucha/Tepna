---
bump: minor
type: changed
brief: none
---

OxyDex: the text of the oximetry grade says "at or over" (#25275 §1).
The grade tests each limit with "at or over", but the text said "over the upper limit" and "at the lower limit".
The field `mos.mosLabel` changes its words for grades 2, 3 and 4.
Grade 2 reads "one or both at or over the lower limit".
Grades 3 and 4 read "one at or over the upper limit" and "both at or over the upper limit".
The grade number `mos.mos` does not change, and thus `overallScore` does not change.
