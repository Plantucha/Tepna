---
bump: patch
type: fixed
---

**The sensor trio power page now tells when a run draws more random numbers than its generator holds.** The page permits 10,000,000 trials for each cell on the GPU. Such a run uses each number of the generator many times, so its windows share numbers. The line below the table of minimum windows now gives the ratio for the largest cell. The file `stats.json` holds the counts.

The page keeps its limit of trials. A limit at the size of the generator would stop near 7,400 trials, and the ±0.15 column needs 20,000.
