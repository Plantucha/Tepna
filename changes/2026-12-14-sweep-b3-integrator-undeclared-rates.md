---
bump: patch
type: fixed
brief: RESIDUE.md
---
The Integrator no longer invents a rate, a cadence or a share that its input did not declare.
An SpO2 series with no declared rate carries `hz: null`, and `desatOnsetsFromSeries` places no onset on it.
A MotionDex effort or activity series with no declared cadence stamps no epoch that lacks its own `tMs`.
`hrAgreement` publishes `flaggedPct: null` when no epoch had two coincident sources, never a measured 0 %.
