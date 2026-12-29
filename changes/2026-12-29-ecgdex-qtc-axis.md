---
bump: patch
type: fixed
---

**The QTc trend chart in ECGDex uses the time of the recording.** Before, its axis counted only the minutes that hold a signal. After a dropout, each later window stood too far to the left. Now each window stands at its recorded time, and the line breaks over the dropout. The values and the export did not change.

The code hash of the ECGDex analysis moves once for this repair. The chart is in `ecgdex-app.js`, a file that the hash covers. Each ECGDex fixture ran again and gave the same output.
