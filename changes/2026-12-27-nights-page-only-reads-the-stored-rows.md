---
bump: patch
type: changed
nodes: [capture-host]
brief: none
---

**The Nights page opens at once, also after a deploy.** The web server now only reads the rows that the
background job stored. It opens no stream and it computes no figure. A closed night that the job has not
reached says "not computed yet", and the page then says when the job last wrote. A night that is still open
says "recording now" or "not closed yet". It shows its files, and it shows no coverage until it closes.
