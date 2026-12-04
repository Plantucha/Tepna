---
bump: patch
type: fixed
---

HRVDex trend charts place each session at its calendar day (residue row `2026-12-04-hrvdex-trend-chart-draws-through-a-day-with-no-session`).

The charts gave each session one slot. So an 18-day hole drew as wide as a 1-day step, and the line ran straight through it. The chart engine now takes an opt-in `xDay` list, one whole day number per point. A point sits at its day, and the line and the area fill break across a day with no session.

A date label needs its own room, so labels no longer stack. A day list of the wrong shape keeps the old slot axis. Bar charts keep their slots.
