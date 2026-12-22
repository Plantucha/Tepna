---
bump: minor
type: added
brief: INTEGRATOR-COMPARATORS-2026-10-18-BRIEF.md
---

Three nodes now export their breathing rate over the night, and not only one number. CPAPDex writes `timeseries.respRate`, one median per mask-on minute, with the sample count beside it. MotionDex writes `motion.respRateSeries`, one row each 30 s. PpgDex writes `resp` on each 5 min epoch, the name that ECGDex uses. A minute with no sample has no row.
