---
bump: patch
type: fixed
brief: none
---

The OxyDex sleep stager states the measured seconds of each epoch.

- An epoch inside a dropout can keep a stage, because the network reads the signal around it. Its record gave only a count of feature columns. That count could read 135 of 135 with no measured second in the epoch.
- Each epoch now has `secondsByBlock`: the measured seconds of SpO₂ and of pulse. A signal that the night does not have gives null.
- The page states how many scored epochs hold no measured SpO₂ second, and how many hold no measured pulse second.
- The last seconds of a night can be too few for an epoch. The answer (`droppedSec`) and the page now state them.
- A model file with no project and no release gives a null `release`, not an empty text.
- No stage changes.
