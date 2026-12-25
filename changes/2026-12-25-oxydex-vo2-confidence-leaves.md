---
bump: major
type: changed
brief: none
---

OxyDex: the VO₂ estimate card no longer shows a confidence number or its bar (#25122, card 2).
The number was a sum of fixed points, not a measure of the error of the estimate.
The export field `vo2Conf` leaves the summary, so a reader of that field gets nothing.
The VO₂ label keeps its own line, because it carries the "(assumed)" note of the age.
`overallScore` does not change, because the confidence number gave it no points.
