---
bump: patch
type: fixed
---

fix(capture-host): the memory curve and the backoff curve keep their order in a repeated hour

The two readers of the journal sorted their points on the civil time. In the hour that a zone
repeats, points of the two passes mixed, and the page drew the curve back over itself.

One function now places the points of the two readers. It gives each point an `axisMs`, which uses
the declared offset and has no step. The page draws on it. The labels stay the civil time, and they
show the zone when the two ends have different zones. Each series names its axis. The heap probe
names the clock of the capture, because that clock absorbs a change of the zone.
