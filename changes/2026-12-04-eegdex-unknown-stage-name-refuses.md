---
bump: patch
type: fixed
brief: none
---

EEGDex refuses a stage-net file whose class names are not wake, light, deep and REM.
The sleep architecture reads null with a reason over a scored epoch that has no key.
A REM latency of 0 over an onset that no scored epoch witnessed now reads null (Tern batch 177, EG-7).
