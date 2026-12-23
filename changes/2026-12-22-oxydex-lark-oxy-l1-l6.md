---
bump: patch
type: fixed
brief: none
---

Correct the ODI of an oximeter file that stores one reading each 2 to 4 s.

OxyDex refuses a coarser file by name. A desaturation longer than 5 min keeps its full length. Hypoxic Load and Hypoxic Burden carry no colour, because no cited band exists.

Exported values move on records of two kinds. A desaturation that now keeps its length changes `wtdsi` and `modl`. A record with a hole changes `ieiMeanSec`, `ieiN` and the values that follow from them. The labels `flatlineLabel` and `hlLabel` have new text.
