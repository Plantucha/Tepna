---
bump: patch
type: fixed
brief: none
---

**The Integrator gives no p-value for an apnea index that it refused, and the tile of confirmed events prints the reason.**

When the desaturations and the surges share no time, or the overlap holds no surge, the fusion tests nothing. The null model gave a p-value of 1 on both paths, and the tile printed "p(spurious)=1". The p-value is now `null` on both paths, and `belowChance` does not change. The tile prints the reason of the refused index and the overlap hours. A night with surges and no confirmed event keeps its p-value (AR-1, Tern #26047).
