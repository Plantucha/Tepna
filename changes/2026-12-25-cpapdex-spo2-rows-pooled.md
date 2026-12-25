---
bump: patch
type: fixed
nodes: [CPAPDex]
brief: none
---

CPAPDex now gives one oximetry value for one night on each surface.

The SpO₂ rows of the full table use each session of the night.

The nadir, the mean, the artifact count and the level changes came from the first session with oximetry, but the ODI and T90 rows above them pooled all sessions. A lower nadir in a later session was thus not in the table. The mean is weighted by the valid samples of each session. On a night with more than one session, each note states how many sessions gave the value. A night with one session reads as before.

The oximetry card and the clinical summary took the ODI and the T90 from the first session too, so one night could show two ODI values. Both now show the value of the night. The card shows the coverage of each session, and it shows no median pulse for a night with more than one session. An old export with no night value shows the values of each session.

When a session has no pulse channel, the card now says that the pulse check did not run. It said that every desaturation had a valid pulse.
