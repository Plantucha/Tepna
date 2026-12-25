---
bump: minor
type: added
nodes: [Integrator, ECGDex]
brief: INTEGRATOR-COMPARATORS-2026-10-18-BRIEF.md
---

The beat interval card now shows what the same fit gives against other beats. ECGDex repeats the fit against the firmware intervals from 5 minutes before and after. A typical difference near that value shows no agreement, and the card says so. A recording with no such intervals has no value there, and the card gives the reason. The axis of the graph starts at 0.
