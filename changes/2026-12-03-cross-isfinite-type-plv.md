---
bump: patch
type: fixed
brief: none
---

Every cross-night engine now reads a series value only when it is a number (Tern batch 76 XC-1, batch 77 A2, A3, A6 and A7). The global `isFinite` converts its argument. An empty string, an array or `false` therefore entered a series as 0, and `true` entered as 1. The six shared engine copies, the OxyDex engine and the CPAPDex engine carry the same type test. The row readers `_v` in HRVDex, GlucoDex and MotionDex use it too, so a numeric string also reads as absent. The CPAPDex metric getters read their fields the same way, so an empty string no longer reaches the export.

A NaN stamp no longer declares a day basis, because `haveT` now reads `Number.isFinite`. The OxyDex and CPAPDex date formatters treat a NaN instant as absent and no longer print `NaN-NaN-NaN`. CPAPDex `nightTms` gives no stamp for a NaN `t0Ms`, and its change-point export carries that absence. The GlucoDex fallback stamps each row with its guarded sort key.

The OxyDex fallback arm of `crossNightBlock` now sorts the nights by stamp, with undated nights last. Before this change, reversed input flipped the sign of `zLatest` and the trend label.
