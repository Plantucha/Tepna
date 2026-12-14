---
bump: patch
type: fixed
brief: RESIDUE.md
---
OxyDex no longer reads an absent second or an unread motion row as a measured value in four metrics.
The respiratory-sinus-arrhythmia estimate (`rsaProxy`) takes the window SD over the measured SpO2 seconds only, and skips a window with fewer than two.
Sleep efficiency and the WASO windows divide by the rows that carry a motion reading.
The PB-window crossing counter skips an absent SpO2 second, so a hole no longer counts as two crossings.
The fragmentation index refuses with `sfiReason: 'motion-unusable'` when the motion column is unusable.
