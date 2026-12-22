---
bump: minor
type: added
nodes: [Integrator, CPAPDex]
brief: INTEGRATOR-COMPARATORS-2026-10-18-BRIEF.md
---

The Integrator compares the heart rate of each source over the night. The sources are the chest ECG, the optical sensor, the ring and the oximeter on the PAP machine. A table shows the rate and the covered time of each source. A second table shows the bias of each pair with its 95 % limits. A graph shows each source over the night.

No source is the reference. A source that gives no heart rate stays in view with its reason. CPAPDex exports the pulse of its oximeter as one mean for each minute.
