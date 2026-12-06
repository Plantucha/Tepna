---
bump: patch
type: fixed
brief: none
---

GlucoDex: only a reading or a declared sensor change can prove the day order of a CGM file, so a
note line no longer moves every reading by months. A change of stated offset inside one file is now
a clock seam: the parser records it in `clockSeams`, counts the shared stamps in `duplicateStamps`,
and the day that holds the seam refuses under `clock-seam`. Each reading keeps its value.
