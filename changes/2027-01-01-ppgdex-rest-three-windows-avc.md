---
nodes: [PpgDex]
bump: patch
type: fixed
date: 2027-01-01
---

**PpgDex takes a resting heart rate from a long recording only when three 5-minute windows or more have a rate.** Before, one such window of a whole night was enough.

- With fewer windows, the page and the export give the reason "fewer than 3 windows with a rate".
- The rate of an earlier recording then stands in, if there is one. If not, the page shows the rate of this recording, and not a resting rate.
- The VO₂max card of a long recording names that rate correctly: the median of its 5-minute windows. Before, it said "session mean".
- The pulse rate on the page does not change. A recording under 90 minutes keeps each value.
