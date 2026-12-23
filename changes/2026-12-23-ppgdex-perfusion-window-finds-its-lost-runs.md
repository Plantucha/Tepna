---
bump: patch
type: fixed
brief: none
---

Leave out of the PpgDex perfusion index each run where all channels hold one value for more than 2 s. The limit is in time, so it is the same at each sample rate. Before this change a run of 2.6 s above the signal range stayed in the index at 55 Hz and at 125 Hz.
