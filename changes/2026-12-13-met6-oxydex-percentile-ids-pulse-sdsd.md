---
bump: minor
type: added
brief: RESIDUE.md
---

### OxyDex registers its SpO₂ percentiles, names why they are absent, and publishes pulse-rate SDSD

- The registry now holds `spo2P5`, `spo2P10`, `spo2P25`, `spo2P75` and `spo2P90`, graded measured. The node already computed and exported them. Before, only `spo2IQR` held an id.
- A night with no percentiles now carries `spo2PctReason`, and the export writes it beside `newMetrics.spo2Pct`. It reads `record-too-short` under 60 rows and `too-few-measured-samples` under 60 measured saturations. A measured night carries null.
- The `hrv` block publishes `sdsd`, the sample standard deviation of the successive pulse-rate differences that `rmssd` reads. It is pulse-rate variability at 1 Hz, not RR-interval HRV, and the registry grades it experimental, the tier of `rmssd`. Under two pairs it is null, with `sdsdReason` `one-successive-pair` or `no-successive-pair`.
- The per-event desaturation table needed no build. `desatProfile.events` already carries each counted event with its onset `tMs`, nadir, depth and duration. A new leg holds its length equal to the ODI-4 count.
- The new test group holds 29 legs on synthetic nights. Five hand-planted faults each turned a leg red.
