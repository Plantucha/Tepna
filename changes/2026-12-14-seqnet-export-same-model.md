---
bump: patch
type: fixed
brief: none
---

The half-precision export of `tools/seqnet-export.py` writes its parity vectors from the rounded model, so the vectors and the weights file hold the same net.
