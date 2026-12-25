---
bump: patch
type: fixed
brief: none
---

capture-host: `allan.stability` now cuts the series at each hole for every key of the record. Before,
only the ADEV curve used the cut. The MDEV behind `phase_noise`, the TDEV, `lag1_noise` and the MTIE
read the series with each hole closed, so a step across a hole of one hour was a step in one sample
interval to them.

The MDEV and the TDEV are now pooled across the runs with the weights of the ADEV.
`lag1_noise` comes from the longest run. Each MTIE window stays in one run, so the MTIE does not hold
the step across a hole. A series with no hole keeps each value. `STABILITY_VERSION` is now
`2026-12-24-pooled-all`.
