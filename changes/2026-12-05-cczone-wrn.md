---
bump: patch
type: fixed
brief: CPAP-CLOCK-CONSUMER-2026-11-28-BRIEF.md
---

capture-host: the CPAP clock companion reads the box zone at the first EDF start and at the last EDF end.
A zone change inside the therapy is a clock seam: `hostZoneMin` is `null` with the reason `clock-seam`.
The host clock filter reads real host seconds, so a fall-back night keeps its rows (CC-ZONE).
