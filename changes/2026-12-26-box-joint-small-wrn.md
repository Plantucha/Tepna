---
bump: patch
type: fixed
brief: none
---
Close three small gaps in the clock checks of the capture box.

- Two threads can ask for the age of a night at the same moment. A clock step then no longer stops one of them.
- The radio probes do not use a status file with a time in the future. Its age is not known.
- A test now holds that the up time of the box includes a suspend.
