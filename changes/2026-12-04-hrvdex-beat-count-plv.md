---
bump: patch
type: fixed
---

HRVDex carries the upstream beat count (HI-2, Tern batch 184 F1 and F2). Its row and its export give one SD1 and SD2 answer.

The JSON import never read `recording.beats`. So a 12-beat night and a 9 000-beat night wrote identical rows and exports. The row now carries the count, storage keeps it, and the export publishes it as `beats`. An envelope with fewer than 20 beats refuses every value under `too-few-beats`, because ECGDex applies that floor to its own HRV windows.

A 0 ms rMSSD or SDNN is a legal reading. The row derived SD1 and SD2 of 0 from it, but the export wrote null with no reason. The export now writes the same 0.

PulseDex refuses a train of one interval value under `zero-variance`, and it names that reason on `hrv.frequency.reason`. The import read only `hrv.absentReason`, so the row kept the null rMSSD and lost the reason. The import now reads that key when the rMSSD is absent, and the row and the export keep `zero-variance`.
