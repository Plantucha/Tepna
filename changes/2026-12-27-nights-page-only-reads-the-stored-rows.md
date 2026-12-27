---
bump: patch
type: changed
nodes: [capture-host]
brief: none
---

**The Nights page opens at once, also after a deploy.** The web server now only reads the rows that the
background job stored. It computes no figure, and for an open night it reads only the end of some streams. A
closed night that the job has not reached says "not computed yet", and the page then says when the job last
wrote.

A night that is still open says "recording now" or "not closed yet". It shows its files, and it shows no
coverage until it closes. A device without a file in an open night says "no file yet" and not "not recorded".
