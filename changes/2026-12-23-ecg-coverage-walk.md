---
bump: patch
type: fixed
---
The covered parts of a merged ECG night now start at their own time stamps. Before, each part started one sample late for each gap before it. That is 7.7 ms for each gap with the chest strap, and 0.46 s after 60 gaps. A recording from one file does not change.
