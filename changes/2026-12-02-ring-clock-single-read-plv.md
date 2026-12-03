---
bump: patch
type: fixed
brief: none
---

The trio fold no longer reports a ring-clock drift of 0 s when the ring sidecar holds only one offset read. `readRingClockLog` in `tools/trio-batch.mjs` now gives `driftS: null` and `spanH: null` when fewer than 2 reads carry an offset. The new `driftSReason` and `spanHReason` fields name the cause: `single-read` for one read, `no-offset-read` for none. These names match `nightqc.rtc_drift_summary`.

The `.dat` cross-check no longer sets the drift allowance to 0 when the drift is absent. It now writes `driftAllowanceS: null`, a `driftAllowanceReason` of `drift unmeasured`, and `disagrees: null`. The arrival line prints the reason. Selftest legs plant a one-read sidecar, a no-read sidecar and a two-read sidecar (Tern batch 38 T-1, batch 46 F1).
