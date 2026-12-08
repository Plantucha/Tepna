---
bump: patch
type: fixed
---

The update watch names the source it never read. One unreadable source among six used to give PASS
with no reason, so an update on that source stayed invisible. The status now reads SHORTFALL and the
reason names each source and its kind of silence. A state file that will not parse keeps its bytes,
refuses a `--notify` and rides the verdict. A board post that fails no longer costs the run its
whole report.
