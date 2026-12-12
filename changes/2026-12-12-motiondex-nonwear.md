---
bump: patch
type: added
brief: none
---
MotionDex publishes a non-wear share by the van Hees 2011 block criterion (MET-7a). The criterion reads each axis over complete 30 min blocks. One arm flags a block when the per-axis SD is under 3.0 mg on two of three axes. The other arm flags it when the value range is under 50 mg on two of three axes. The node-export carries `motion.nonwearFrac` and `motion.nonwearBlocksJudged`. The activity block also counts the blocks that each arm flagged.

A block counts only when the device recorded each of its 60 epochs and the box blanked none. A constant-magnitude epoch stays in, because a still device off the body is the thing that the criterion looks for. A null share carries `nonwearReason`. It names one of three cases: the span holds no block, no block is complete, or a clock seam moves rows between blocks.

The registry grades the share `experimental`. The authors derived the criterion on a wrist, and nobody validated it on a chest. The citation ledger gains the van Hees 2011 DOI.
