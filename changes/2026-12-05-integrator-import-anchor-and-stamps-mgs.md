---
bump: patch
type: fixed
---

# The Integrator's OxyDex and posture import paths read their anchor and stamps as measured numbers

A string `t0Ms` no longer anchors an OxyDex night. The night reads as undated, with no end, and counts the events it could not place. The count carries the reason `no-anchor`.

A bare `HH:MM:SS` spike now rolls past midnight, as an envelope event does. A top-level `startEpochMs` or `t0Ms` anchors the envelope events when `recording` carries none. A non-numeric posture offset is no longer a sample.

No current emitter writes these shapes. Each item has one test and a plant that reds it.
