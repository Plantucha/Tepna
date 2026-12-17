---
bump: patch
type: fixed
brief: none
---

The ECGDex export gives a null count of clock resyncs and seams when no scan of the device clock ran. Before, it gave 0, which reads as a scan that found none. The trio fold keeps the same rule when one part of a night has no scan.
