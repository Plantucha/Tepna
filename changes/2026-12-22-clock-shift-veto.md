---
bump: minor
type: fixed
nodes: [Integrator, OverDex]
brief: INTEGRATOR-COMPARATORS-2026-10-18-BRIEF.md
---

The Integrator no longer moves the events of a device on the word of the event fit alone. A clock shift that the fit proposes now needs a heart rate that confirms it. A pooled shift of a PAP machine applies until a breathing rate contradicts it. When no breathing rate confirms it, the page and the export say that it is not confirmed.

The page names each shift that it did not apply, with the reason. It also says that the events of two devices can stand on different clocks. The export holds each refused shift with its tests.

A shift that a rate confirmed moves the whole record, and so does a shift from a clock readback of the ring. A pooled shift that no rate confirmed moves the events only, and the heart rate stays on its own clock.

A recording with a clock reset or a recorded seam does not judge a shift of another device. A best shift with no reading beside it confirms nothing, because two recordings with a short overlap can end the search too early.
