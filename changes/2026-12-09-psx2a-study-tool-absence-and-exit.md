---
bump: patch
type: fixed
brief: RESIDUE.md
---

Three more study tools separate a measured zero from a value they never read.
The respiration headless run sums only the cells that carried a number, and
names the nights whose cell was blank. The fusion tool drops a flat channel
instead of dividing by its zero spread, and prints the epoch census beside
each median. The comb sweep leaves no lag for a block that matched nothing.

Two of the three exited 0 after printing that they measured nothing. They now
exit 1 on that path, and they tally the loads they refused by reason.
