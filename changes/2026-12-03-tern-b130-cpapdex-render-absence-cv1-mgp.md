---
bump: patch
type: fixed
brief: none
---

The CPAPDex hour axis spans the night. The leak card states its population and its refusal. A night trend breaks at an absent night.

Four defects in `cpapdex-render.js`:

- The AHI-by-hour axis read `therapyHours`. That figure sums mask-on minutes. The bucket index is a clock offset from the night start. On a night of two sessions with a two-hour gap, the gap hours drew as quiet bars. Two real therapy hours fell past the axis. The axis now spans the night start to the last session end. Each bucket carries its covered minutes. An hour with no therapy draws as a shaded slot, and the chart counts those hours.
- The leak card read four numbers. It dropped the two facts the producer ships beside them. A night whose mask came off throughout rendered the same bytes as a device with no leak lane. A pooled percentile from one session of three read as a whole-night figure. The card now prints the refusal and the session count. The leak KPI does the same.
- The night-trend sparkline skipped an absent night. It joined the two measured nights either side. The stroke now ends at the absence. The next stroke starts after it, and the absent slot carries a tick.
- The per-night history row printed `leak —%`, a unit over no value. The sign now sits inside the measured arm.

All four sites are render-side. So `computeHash` does not move and no fixture owes a re-run. The new suite group adds 33 assertions over the four rules, their controls and three source legs.
