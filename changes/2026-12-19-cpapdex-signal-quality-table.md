---
bump: minor
type: added
brief: SIGNAL-QUALITY-TABLE-2026-11-14-BRIEF.md
---

CPAPDex shows the shared signal-quality table above the key metrics. The table has six columns, one for each channel of the machine.

The coverage cell gives the readings as a share of the time that the files declare. An oximeter that nobody wore shows 0 %.

The flatline cell counts runs of one unchanged airflow value that last two seconds or more. The rail cell counts samples at the range that the file declares.

A rich export carries the same facts in `signalQuality`. The normal export does not change.
