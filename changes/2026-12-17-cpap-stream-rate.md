---
bump: minor
type: added
brief: CPAP-AS11-BLE-WIRE-NOW-2026-09-07-BRIEF.md
---

The monitor now offers three rates for the live CPAP stream: 25 Hz, 6.25 Hz and 0.5 Hz. The choice applies to one start. The EDF header states the rate of its samples, where it stated 25 Hz before at every rate. At 0.5 Hz the box writes no EDF and gives the reason, because flow at that rate does not show each breath.
