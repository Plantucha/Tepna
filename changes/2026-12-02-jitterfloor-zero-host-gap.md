---
bump: patch
type: fixed
brief: none
---

- Bound the folded jitter base on the smallest positive host gap, so a zero gap claims no floor.
- Read the jitter base, the lattice fit and the residual from the measured host gaps only.
- Count the coalesced frame pairs in every stream record, on both jitter paths.
- Refuse a floor on either path when no host gap is positive.
- Pin the measured-gap rule with twelve kill cases, plus one argued equivalence entry.
