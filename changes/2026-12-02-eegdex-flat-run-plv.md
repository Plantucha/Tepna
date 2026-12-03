---
bump: patch
type: fixed
brief: none
---

EEGDex now uses one flat-run and rail-run rule for the epoch walk and for the signal-quality census (Tern batch 52 C1 and C3). Before this change, an epoch refused only when every sample was identical. The census counted a constant run of 0.5 s. Fifteen seconds of a disconnected electrode inside one epoch therefore showed as a flat run in the table. The hypnogram scored the same epoch. The step edge also lifted that epoch's sigma share from 0.1 % to 32 %.

`runCensus` is now the one counter. A counted flat run or rail run inside an epoch is a discontinuity under the owner ruling of 2026-09-17. The epoch refuses with `flat-run` or `rail-run`.

A constant stretch under 0.5 s is not a run, so it stays signal. Each hypnogram row and each spectrum row now carries `flatShare`, and `railShare` when the file declared a range. With no declared range, `railShare` is null. The EEGDex goldens did not move.
