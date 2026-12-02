---
bump: minor
type: added
brief: CPAP-CLOCK-CONSUMER-2026-11-28-BRIEF.md
---

The Integrator now applies a measured CPAP clock offset (CPAP-CLOCK-CONSUMER §5). A CPAPDex export with `clockAlignment` rung 1 or 2 moves that node's events by `shiftMs`, once. That node then takes no fitted skew. The pooled fit still runs on the shifted events and reports the residual. A residual over 10 s sets `clockAlignment.disagreementFlag: true` and shows a warning line. A record without the field takes the rung 3 path, as before.

The Integrator and OverDex also show a clock correction that the pooled fit applied when the pairwise check named no node. On night 2026-11-22 the CPAP moved −82.4 min and no line said so.
