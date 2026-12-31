---
nodes: [MotionDex]
bump: patch
type: fixed
---

**MotionDex shows no clock rate when it refused the pair of clocks, and a loaded export shows the body position again.** This change repairs five points of the MotionDex audit.

- A refused clock pair has no rate on the page, and `hostAxis.ppm` is `null` in the export. The reason keeps the rejected number.
- A loaded export draws the body position lane from `motion.postureRuns`. A run with no position keeps its reason.
- The export has three new fields: `motion.activityTotalCounts`, `motion.respBreathCount` and `motion.effortAmplitudeG`. The page reads them from a loaded export. An older export keeps the dash.
- A recording with no time stamp writes `null` for its shares, its movement index and its respiratory rate. Before, the JSON dropped these fields.
- In that case `dwellFracReason` and `immobileFracReason` give the reason of the refused block.
