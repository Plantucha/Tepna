---
bump: patch
type: fixed
brief: none
---

OxyDex no longer counts the usual level after a rise of SpO2 as a desaturation.

- The ceiling baseline stays high for some minutes after a rise. Thus a return from 99 to 96 read as a 3 % fall. A made-up night with a rise to 99 for 31 s each 10 min gave 24 events. The oximeter self-gate did not remove them.
- An ODI-3 or ODI-4 event now counts only when SpO2 falls into it and comes back out of it. An event of 150 s or more must also start from a level that held before it.
- ODI-4, ODI-3 and each figure that reads the same events can go down. ODI-1 and the profile's dip count do not change.
- `odi4.levelChangeCount`, `odi3.levelChangeCount` and `desat.levelChangeCount` give the count of removed events. The ODI card names that count when it is more than 0.
- An event at the start of the record keeps its place, because no sample before it can show the fall. An event of 150 s or more can show its rise at any later time, because such an event can close while SpO2 is still low on a long plateau.
- The fall can come in the 60 s before the event, the same time as the rise after it. Thus a true dip that falls slowly keeps its place. With 15 s, 24 of 24 made-up dips with a 60 s fall were removed.
- When the sample directly before the event is absent, the rule does not look for the fall. It does not look back across the gap either, because a gap can hide a change of level. Thus a dip whose fall is in a gap keeps its place.
