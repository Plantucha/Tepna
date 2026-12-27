---
bump: patch
type: fixed
brief: none
---
PpgDex reads the clock-seam file of a headband recording. Before, it did not pair the file, and the seam state of each headband recording was unknown. The time of each seam is now counted from the first optical sample, not from the first packet.
