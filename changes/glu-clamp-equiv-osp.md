---
bump: patch
type: fixed
brief: none
---
The equivalence ledger loses eleven GlucoDex entries of `detectClampSaturation` that were not equivalent. New tests hold the two vendor bands of the clip check at each edge (53 to 57 and 195 to 205 mg/dL), the two vendor names, and a hard rail of exactly 10 times. Each of the eleven mutants now fails a test.
