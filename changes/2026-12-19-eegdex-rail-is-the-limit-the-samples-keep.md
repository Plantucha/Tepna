---
bump: patch
type: fixed
brief: none
---

EEGDex reads a sample past the declared EDF range as signal, so a file whose header gives only a scale keeps its epochs. The rail is then the end of the stored sample.
