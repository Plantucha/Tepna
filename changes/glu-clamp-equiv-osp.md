---
bump: patch
type: fixed
brief: none
---
The equivalence ledger loses sixteen GlucoDex entries of `detectClampSaturation` that were not equivalent. It also loses one entry whose line left the source. New tests hold the two vendor bands of the clip check at each edge: 53 to 57 and 195 to 205 mg/dL. They also hold the two vendor names, a hard rail of exactly 10 times, and the three limits of a pile-up at their exact value. Each of the sixteen mutants now fails a test.
