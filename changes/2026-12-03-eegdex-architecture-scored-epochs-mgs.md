---
bump: patch
type: fixed
---

EEGDex no longer counts a refused epoch as a scored one (Tern batch 112 A1, A2; batch 128 F1, F2, F3).

The sleep architecture now reads the stage series after the hypnogram nulls it. TST, SE, the shares and the latencies count only scored epochs. `architectureUnscoredEpochs` gives the count that the architecture did not use.

A flat run is now counted at its full length across an epoch edge. A 0.6 s run that an edge split into two 0.3 s halves now counts in both epochs.

The spectrogram note gives the number of epochs with no spectrum and the columns that average over one. The band series lifts over a group that holds an absent epoch. A detection with no stage is drawn in the absence grey, not on the wake path.
