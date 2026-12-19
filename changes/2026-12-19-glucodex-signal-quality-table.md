---
bump: minor
type: added
brief: SIGNAL-QUALITY-TABLE-2026-11-14-BRIEF.md
---

GlucoDex shows the shared signal-quality table above the key metrics. The table has one column, the glucose sensor.

The coverage cell gives the readings of the wear as a share of the expected count. The flatline cell counts each run of one unchanged value that lasts two hours or more.

The rail cell counts the readings at the limit of the sensor, and the rows that the vendor wrote as Low or High.

A rich export carries the same facts in `signalQuality`. The normal export does not change.
