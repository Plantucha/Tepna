---
bump: patch
type: fixed
apps: [CPAPDex]
brief: none
---

Count the time that two CPAP sessions share only once in the hours of the night. Two copies of one recording can both stay in a night, when each holds something that the other does not. Before this change the night added their mask-on hours together, so the usage was too long. An event that both copies hold now also counts once, so the AHI does not move with the number of copies. A night whose sessions do not overlap keeps its numbers.
