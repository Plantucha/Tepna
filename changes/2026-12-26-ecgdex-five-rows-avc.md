---
bump: patch
type: fixed
nodes: [ECGDex]
---

ECGDex: five small corrections.

- A median of an even count of values is now the mean of the two middle values. It took the upper one in the correction of the intervals, in the same correction of the device intervals, and in the breathing rate from motion of each epoch.
- The motion gap file: a row that cannot be read is now counted. The signal quality table shows the count. A file in which no row can be read shows as not read, with the reason.
- The motion median is empty when no motion was measured. It was 0.
- A CVHR/h or DFA α1 that could not be computed now keeps its place in the hero, with a dash and the reason.
- Files load in the order in which you drop them. A slow older drop can no longer replace the newer recording on the screen.
