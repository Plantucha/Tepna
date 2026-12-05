---
bump: patch
type: fixed
---
MotionDex weighs `supineFrac` across sessions by the posture share of each night (Tern batch 196 M1, unit MX-4). The posture block can read a 5 min chest record while the activity block reads an 8 h wrist record. MX-3 weighed the short supine share by the wrist coverage, so it counted as a full night.

- The MotionDex export adds `motion.dwellCoveredFrac`, the share of the posture grid that the posture floor kept.
- `supineFrac` uses the per-metric `weightOf` that CX-2 added to `CrossNightEnvelope.build`. The series row and the Integrator carry the metric weight through the CX-2 fields `metricWeights` and `metricWeightAbsent`.
