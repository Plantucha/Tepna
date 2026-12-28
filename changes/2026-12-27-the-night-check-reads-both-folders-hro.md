---
bump: patch
type: fixed
brief: none
---

**capture-host: the night check reads both folders of one night**

- A night that starts before midnight has files in two folders. The rates, the arrival floors and the ring contact now come from both.
- Coverage divides the rows of each file by the rate of its own folder. Each row of `rates` names its folder.
