---
bump: patch
type: fixed
brief: none
---

Four profile surfaces now state the population behind the number.

The OxyDex auto-detect pills, the HRVDex banner span, the ECGDex HRV-trend chip
and the ECGDex resting-HR tile published a pooled figure with no count. A median
of six nights read as a median of ten. Each pill, chip and tile now names the
nights or epochs it read against the nights or epochs the caller gave it.

Four pools also admitted a null, because the global `isFinite(null)` is true and
`(a, b) => a - b` sorts a null as zero. One epoch whose HR the engine refused
could floor the ECGDex p5 at 0, one undated HRVDex row made the banner span
20000 days, one night with no HR extreme made the OxyDex range NaN and erased
the pill, and `null + 45` gave the HRmax entry a margin nothing measured.
`Number.isFinite` is the guard on every one of them.

The GlucoDex target band rode `personalization.profile` raw, inside an object
whose note reads "null = default/auto", so the shipped 70-180 consensus default
read as a band this user chose. Each bound now answers for its own origin, and
an unentered bound appears under `assumedDefaults`.

`glucodex-dsp.js` and `ecgdex-dsp.js` moved, so the GlucoDex and ECGDex export
bytes move with them. 45 assertions in one suite group hold each row.
