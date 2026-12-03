---
bump: patch
type: fixed
---

ECGDex: the published order statistics and pair counts now exclude a dropout.

`maxRR` reported the longest DROPOUT as the longest heart-beat interval, and
`ecgdex-registry.js` describes the field as the longest NN post-clean. `nn50` counted
every cut pair while the pNN50 beside it excluded them, so one record carried two
populations. `triangularIndex`, `medianRR`, `q25` and `q75` binned the absence as an RR
interval.

Distribution statistics now read the gap-free base `_base`, the argument `meanRR` and
`sdnn` already make. `nn50c` and `fragmentation` take a mask instead, because a filtered
array joins the two sides of each dropout and invents the successive difference the cut
removed. `fragmentation` segments at each cut and pools the counts. The row carries the
longest removed span as `maxRRGapSpanning`, and reads `null` on a contiguous record.

`nn50c` refuses an empty pair population with `null`, and `triangularIndex` refuses an
empty base. Both published a 0 or a NaN before.
