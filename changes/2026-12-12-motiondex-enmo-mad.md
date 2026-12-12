---
bump: patch
type: added
brief: none
---
MotionDex publishes three raw-magnitude statistics that other actigraphy tools report (MET-3). The node-export carries `motion.meanEnmoG`, `motion.madG` and `motion.meanAccG`, in g, over the same covered epochs as `movementIndex`. The registry grades MAD and the mean magnitude `measured`, because each is a frame-invariant direct statistic. It grades ENMO `experimental`, because ENMO subtracts a fixed 1 g and this node runs no autocalibration step.

Each statistic is null with `accelStatsReason` when no epoch passed the coverage floors, or when the activity block refused. A MAD window counts only inside a covered epoch and only with 2 rows or more. The citation ledger gains the two source DOIs, van Hees 2013 and Vähä-Ypyä 2015.
