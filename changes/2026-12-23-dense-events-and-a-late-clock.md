---
bump: patch
type: fixed
---

**Two clocks that disagree now get a line on the page when the records have many events.** The chance floor rises with the count of events. Two nodes that shared each of 80 events in 6.7 h, 30 minutes apart, stayed under the peak limit, so the Integrator said nothing.

Such a pair is now read a second way. Its peak must stand 6 standard deviations above the chance floor, and the fit of each side must confirm the lag. The pair then goes into `clockSkew.unattributed` with `underPeakLimit: true`, and the page prints its size. No node gets a finding, and no event moves.
