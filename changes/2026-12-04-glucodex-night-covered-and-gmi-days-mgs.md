---
bump: patch
type: fixed
---

GlucoDex no longer reports a measured zero for night lows it never looked for. The cross GMI trend now carries its days of wear (GH-1, Tern batch 195, S3 and S1).

A record with no reading from 00:00 to 06:00 returned an empty night-low list, and that list read as a checked result. With a measured rate and no covered night, the list is now null with `nocturnalHypoReason: 'no-night-covered'`. A night counts as covered when it holds 15 minutes of analyzable or below-range readings. The result always publishes `nocturnalNightsCovered`.

The pill prints the reason. The report row prints "no night covered". The ECG hypo read takes the same reason, so it never borrows the cadence reason. A partial wear keeps its list, and the pill names its covered nights.

The cross GMI block now carries `gmiDays` for each record, `gmiShortRecords` and `gmiLabel`. The label reads "GMI (under 14 d)" when any record has under 14 days of wear. The GMI value and its `validated` grade stay as they were.

`computeHash` moves for the GlucoDex bundle, so I regenerated its fixtures.
