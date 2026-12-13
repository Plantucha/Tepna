---
bump: minor
type: added
brief: RESIDUE.md
---
ECGDex and PulseDex publish ULF power, the band at or below 0.003 Hz (MET-8f). The figure needs a record of at least 24 h. A shorter record gives a null and names its span. The nodes average the intervals in 60 s bins and run a Lomb–Scargle periodogram over the bin means. A dropout lowers the bin count and keeps the value. A refused PulseDex record carries the record reason, such as `clock-seam`.
