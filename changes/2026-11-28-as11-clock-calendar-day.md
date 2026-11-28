---
bump: patch
type: fixed
brief: none
---

Refuse an AS11 device stamp whose day the month does not have.
The old guard tested the day against 31 alone, so a short month rolled onto a wrong epoch.
