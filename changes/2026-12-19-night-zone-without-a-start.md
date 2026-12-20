---
bump: patch
type: fixed
---

A capture night on which the daemon did not start keeps its time zone. `nightqc.night_zone` takes the zone from the last start before that date and reports `carried`. The CPAP clock companion of such a night gets its host zone, and the next harvest writes a refused companion again.
