---
bump: patch
type: fixed
brief: none
---
HRVDex now reads a negative pNN50, MxDMn or AMo50 as an absent value. Before this, a damaged file with a pNN50 of -20 gave a negative count of NN50 intervals. A 0 stays a 0.
