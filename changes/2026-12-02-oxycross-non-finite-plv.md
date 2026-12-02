---
bump: patch
type: fixed
brief: none
---

`OXYCross.nightTms` and `OXYCross.nightWeight` in `oxydex-cross.js` now answer null for a non-finite input. A NaN, an `Infinity` or a string `stats.startTs` reached the cross-night time axis as the night's `tMs`. A stated but unusable stamp now answers null, and it does not borrow the date field.

A bare `stats.coverage` of `-Infinity` passed the null test and weighed as a measured 5 % night. NaN and `Infinity` gave a non-finite weight. Each now answers null, so the envelope flags the night as `weightAbsent`. No producer writes these values today. Six new assertions in `tests/dex-tests.js` pin each case.
