---
bump: patch
type: fixed
brief: none
---

The ECGDex heart-rate line no longer removes correct seconds when early beats occur often.

- A second was absent when most of its five seconds came from replaced intervals and one beat there had no trust. With one early beat in two to four and mild noise, that removed up to half of a correct line in a made-up recording. Now more than half of the beats in the five seconds must have no trust. A beat that the confidence filter removed is still sufficient.
- The CVHR card draws one point for each window of a long night. A removed part that is shorter than the window is now a gap in the line. Before, the line could run across it.
