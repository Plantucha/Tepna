---
bump: patch
type: fixed
brief: none
---
PpgDex counts the cadence windows that can read a doubled rate. A diastolic wave at 40–48 bpm can double the heart rate while each quality row reads 100 %. A window counts when a division by two, on any pass, scored 0.95 of the peak or less. The export now carries `cadenceDoubtPct` and `cadenceDoubtWindows`, and both are null when no window ran. Over half, the page says that the rate can be two times the true one. The heart rate keeps its value.
