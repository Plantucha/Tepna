---
bump: patch
type: fixed
brief: none
---

EEGDex no longer publishes five band shares of 0.0 % for a night whose power sits above 30 Hz (Tern batch 52 C2). The five bands stop at 30 Hz, and the total runs to 45 Hz. A night of pure 40 Hz pickup therefore gave five measured zeros, `reason: null`, and an alpha/theta ratio of two near-zero medians.

`epochBands` now returns `bandCover`, the share of the total that the five bands hold. An epoch whose cover is under 0.05 % gives no shares, because every share rounds to 0.0 % there. `nightBands` publishes the night's `bandCover`, counts `shareEpochs` and `noBandPowerEpochs`, and refuses `rel`, `alphaRel`, `thetaRel` and `alphaTheta` with `no-band-power` when no epoch holds band power. Total power and SEF95 stay measured. The two EEGDex goldens gain the new fields only.
