---
bump: patch
type: fixed
brief: none
---

**The Integrator keeps an absent run start, an absent pulse count and an unchecked clock readback absent.**

- R1 · A run of sleep or posture needs a finite start and a finite end. The Integrator refuses any other run before it makes points, and `undatedRuns` counts the refused runs. Before this change, a null start made points in 1970.
- R2 · A ring segment without a finite `tMin` has no start, and the segment before it has no end. Before this change, the segment moved to the start of the night.
- R3 · A CPAP pulse window with an absent count gives a null rate. Before this change, the rate stayed.
- R4 · A clock readback moves a record only when its reset field says `false`. A null field means that nobody checked. The fusion lists each refused offset in `clockSkew.readbackRefused`, with the reason `readback-not-verified`.
- The tests that build readback records by hand now state `rtcResetSuspect: false`.
