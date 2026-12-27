---
bump: patch
type: fixed
nodes: [ECGDex]
---

ECGDex: five small corrections.

- A median of an even count of values is now the mean of the two middle values. It took the upper one before. This changes the correction of the ECG intervals and of the device intervals. It also changes the breathing rate from motion of each epoch.
- The motion gap file: a row that cannot be read is now counted. The signal quality table shows the count. A file in which no row can be read shows as not read, with the reason.
- The motion median is empty when the file holds no motion. It was 0.
- A CVHR/h or DFA α1 with no value now keeps its place in the hero. It shows a dash and the reason.
- Files load in the order in which you drop them. A slow older drop can no longer replace the newer recording on the screen.
