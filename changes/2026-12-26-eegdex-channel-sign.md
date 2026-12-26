---
bump: minor
type: added
brief: none
---

EEGDex says that the sign of the EEG channel is not known. An EEG file does not state which way the signal points. The stage model has two inputs that depend on the sign: the slow-wave share and the K-complex count.

The page now runs the model a second time with the opposite sign. It gives the number of epochs that get a different stage, beside the number of compared epochs. The export holds the same numbers in `stageSign`. When there is no second answer, the count is absent and a reason says why. The stages do not change.
