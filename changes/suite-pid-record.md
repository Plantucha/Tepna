---
bump: patch
type: fixed
---

**The mutation suite removes its own record on each exit, and no other record.** Before, only a clean end of a sweep removed `suite.pid`. A sweep that gave up or crashed left the record behind. A suite that ended first also removed the record of a second suite, and `--kill` could then not find the second one.

The suite now keeps a record in two cases: it names another suite, or its sweep child still runs.
