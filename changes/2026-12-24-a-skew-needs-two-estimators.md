---
bump: patch
type: fixed
brief: none
---

Three repairs in the capture-host:

- A clock rate is quotable only when its two estimators agree on the offset. One bad point or a clock step tilted that rate, and it stayed quotable.
- The live CPAP stream counts the frames that come after a link drop. The link guard had removed the drop probe, so this count was absent.
- A second close of one CPAP link does nothing. It can no longer free the link of the next user.
