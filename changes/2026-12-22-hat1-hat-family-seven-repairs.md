---
bump: patch
type: fixed
brief: none
---

The three-cornered-hat kernels of `analysis-stats.js` and their mirror in `sensor-trio-worker.js` no longer give a number for an input that they cannot measure.

- The fused hat uses 1.2533 × the mean absolute deviation as its scale when the MAD of the ranges is 0.
- The two hats exclude a second with a value that is not a finite number.
- They count each such second in `excluded`.
- `tchSigmasPairwise` and the N-corner hat of the worker follow the same rule and give the same count.
- The block bootstrap gives no interval for a corner that has no point, and it names the reason.
- Each other corner of the bootstrap carries its count of kept replicates.
- `patHatCornerStatus` gives the status `absent` for a variance that is not a number.
- `patDifferencedHat` excludes a pair of windows that has no time, and it counts the pair.
- `parseDerivedHr` reads an empty `c` or `sqiMean` cell as absent, not as 0.
- `tchSigmasPairwiseFromVars` refuses an absent variance and a ρ outside -1 to 1, each with its own reason.
- `nCornerHat` refuses a negative pair variance and two corners with one name.
