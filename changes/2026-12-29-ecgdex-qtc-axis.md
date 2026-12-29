---
bump: patch
type: fixed
---

**The QTc trend chart in ECGDex uses the time of the recording.** Before, its axis counted only the minutes that hold a signal. After a dropout, each later window stood too far to the left. Now each window stands at its recorded time, and the line breaks over the dropout. The values and the export did not change.
