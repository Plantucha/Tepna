---
bump: patch
type: fixed
brief: none
---

Send the parsed record of a PpgDex adapter across the frame, so the orchestrated road keeps the counter-step scan.

`PpgDex.compute` built the record of a frame again from a fixed key list. A record with a counter step thus exported a measurement, 0 resyncs and `device-only`. The two adapters now send the parsed record, and the export of the frame road is equal to that of the text road. A frame with no parsed record gives null for both counts, with a reason.

Three small faults leave with it. A short record with no resync no longer names a resync in its axis reason. A last row that the parse drops no longer gives `endEpochMs`. A site that a frame gives has the source `declared`.
