---
bump: patch
type: fixed
brief: none
---
HRVDex now reads a negative value as an absent value in eight more fields: pNN50, MxDMn, AMo50, Mode, total power, LF, HF and VLF. Before this, a damaged file with a pNN50 of -20 gave a negative count of NN50 intervals. A negative VLF gave a negative VLF share, and it made HF n.u. and LF n.u. too small. A 0 stays a 0.
