---
bump: patch
type: fixed
brief: none
---
The cross-night trend test corrects its variance for equal values, in each of the eight nodes. A metric with few different values, such as resting heart rate in whole beats, no longer reads as stable after a clear step. Three nights at 58 bpm and then three at 64 bpm give p 0.081 by the normal approximation, not 0.133. The exact value is 0.100.
