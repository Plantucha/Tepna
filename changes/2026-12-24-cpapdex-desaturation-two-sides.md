---
bump: patch
type: fixed
brief: none
---

CPAPDex no longer counts the usual level after a rise of SpO2 as a desaturation.

- The CPAPDex oximetry lane uses the same trailing p90 ceiling as OxyDex. Thus it had the same fault: a return from 99 to 96 read as a 3 % fall.
- CPAPDex now has a copy of the OxyDex two-sides rule, because it carries no OxyDex module. The copy has two changes only. A sample counts when it is in the CPAPDex range of 50 to 100. The event field `terminal` marks a record that ended in the event.
- A made-up night with a rise to 99 for 31 s each 10 min gave 12 events. Now it gives 1 event, and the rule removes 11 as a change of level.
- `oximetry.levelChangeCount` gives the count of removed events. The oximetry card names that count when it is more than 0.
- ODI, `desatCount` and each figure that reads the same events can go down.
- A shared test runs both copies of the rule on the same 6 made-up nights and finds no difference.
- The export has the new field `levelChangeCount` beside `artifactCount` in each oximetry record. It is null when no oximeter gave a value. The metrics table has the same count.
