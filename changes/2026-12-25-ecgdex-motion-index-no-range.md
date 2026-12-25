---
bump: patch
type: fixed
---
ECGDex: the motion index is empty on a night with no range of motion.

The index puts each epoch between the median and the 95th percentile of the night. With no range between them, it stretched noise from 0 to 100. The motion vote already refused such a night. The index now does the same, and it gives the reason `no-motion-range`.
