---
bump: patch
type: fixed
brief: SOLID-NIGHT-2026-09-23-BRIEF.md
---

**The solid-night judge does not pass a night that it did not examine.**

- A reset of the RTC inside the night now fails the RTC band. The band looked for a word that no writer wrote.
- A calendar day with no verdict ends the count of consecutive nights.
- The search for an unrecorded clock shift reports the strongest shift. One large shift no longer hides a second one.
- A file boundary that has no judgement inside the worn interval gives UNKNOWN.
- The box starts at most one 31-day stitch for each poll. A changed set of solid nights starts it.
- A failed stitch waits six hours before the next try. The journal and the status show its result.
