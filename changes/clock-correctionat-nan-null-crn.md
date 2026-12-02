---
bump: patch
type: fixed
brief: none
---

`DexClock.hostAxis(...).correctionAt()` returns `null` for a NaN query (an unparsed stamp has no position on the axis). Before, it returned `0`, and a caller could not tell that from a measured zero correction (ABS-clock-1, Shrike item 35). A `±Infinity` query now takes the FLAT clamp that the Clock Contract names for a query outside the anchors, the same answer as `±1e9`. Before, it returned `0`. A NaN query still gives a NaN beat time at every caller, because `devMs + correction` is NaN for any correction. The new tests pin both arms.

`validateNodeExport` in `crossnight-envelope.js` no longer accepts a non-finite `tMs` or `startEpochMs` as a placeable clock (ABS-crossnight-1). `typeof NaN` is `number`, so an event with `tMs: NaN` and no `t` passed, and it also hid the clock-placement warning. The three checks now use `Number.isFinite`. The new tests pin `NaN`, `Infinity` and `-Infinity` on both fields.
