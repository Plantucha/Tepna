---
bump: patch
type: fixed
---

A metric with one measured night now exports `central.median`, `central.iqr`, `central.min` and `central.max` as `null`, not as dropped keys.

`crossNight` returns early at `n < 2` and omits those four fields. Then `crossnight-envelope.js` copied the four absent values into `central`. `JSON.stringify` drops an `undefined` key. A reader then could not tell a field that was not measured from a field this export version does not carry. The envelope projection now passes each of the four through `_safe`, which writes `null` for an absent value. One place covers all eight `*-cross.js` engines.

Residue-fixed: 2026-12-01-the-single-night-crossnight-return-omits-median-iqr-min-and-max
