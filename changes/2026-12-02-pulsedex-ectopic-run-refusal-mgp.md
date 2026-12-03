---
bump: patch
type: fixed
---

PulseDex refuses the HRV family when one run of flagged beats fills the artifact cleaner's own median
pool. The cleaner replaces a flagged beat with the median of its 11-beat neighbourhood, so a flag run
of 11 beats leaves the centre beat no clean neighbour: the pool is then drawn from the artifacts the
pass is correcting, and the correction carries the run's own level. The record now answers `null` for
`sdnn`, `rmssd`, `pnn50` and the Poincare pair, names the reason `ectopic-run`, and reports the run it
measured beside the pool width it measured against. A clean record, and a run shorter than the pool,
keep every metric.
