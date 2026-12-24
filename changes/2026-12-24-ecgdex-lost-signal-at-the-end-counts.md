---
bump: patch
type: fixed
brief: none
---

The ECGDex heart-rate line now goes to the end of the record. Before, it stopped at the last beat, so a lost signal after that beat was not counted. A flat last minute read as 0 s of dropout, and the device card gave a coverage of 1.

The seconds after the last beat are now absent, with their cause. The cause is a dropout when no beat comes for more than 10 seconds. It is untrusted beats when noise fills the end. The events and the hours of the CVHR index do not change.
