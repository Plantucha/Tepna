---
bump: minor
type: changed
nodes: [Integrator]
brief: FUSION-REPORTS-2026-10-11-BRIEF.md
---

The positional apnea finding now compares events per hour. Before, it used the share of the events that occurred on the back. Thus a night with most of its hours on the back gave "yes", also when the rate was equal in each position.

The Integrator counts the events and the hours on the back, and on the side or the front. The answer is "yes" when the rate on the back is at least 2 times the other rate and the 95 % range stays above 1. It is "no" when the full range is below 2. For all other cases the page shows no answer and gives the reason. Upright time has its own count and is in no comparison.

An answer needs 15 minutes and 10 % of the known time in each of the two groups, and an H10 chest strap. For another mount, the page shows the counts under the direction of the sensor. A file from before the axis correction gives no answer until you export the night again.

The share stays in the export as `supineRate`. It decides nothing. The new export keys are `positionalReasonCode`, `byBodyPosition`, `bySensorDirection`, `eventsNoPosition`, `hoursNoPosition`, `rateRatio`, `rateRatioLo`, `rateRatioHi` and `eventSpread`.
