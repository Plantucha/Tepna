---
bump: patch
type: fixed
nodes: [CPAPDex]
brief: none
---

The SpO₂ rows of the full CPAPDex table now use each session of the night.

The nadir, the mean, the artifact count and the level changes came from the first session with oximetry, but the ODI and T90 rows above them pooled all sessions. A lower nadir in a later session was thus not in the table. The mean is weighted by the valid samples of each session. On a night with more than one session, each note states how many sessions gave the value. A night with one session reads as before.
