---
bump: patch
type: fixed
---

fix(cpapdex): the ECGDex co-import reads a surge time only when the whole text is a time

The co-import searched each text for the first thing that looked like a time. A text such as
`window 01:00 to 02:30` became a surge at 01:00, and `11:05 PM` became 11:05 in the morning.

- The text is now a clock time, or a year-first date with a clock time. Any other text is no time,
  and the surge counts as untimed.
- A stated date stands as written, so a surge of another night does not move onto this one.
