---
bump: patch
type: fixed
brief: none
---

The ECGDex parsers now read a value from the column its header names. A cell the file did not carry is a counted drop. It is never a number from the column beside it (Tern batch 105, rows A2 to A4).

`parseECGLines` and the app's streaming Worker read the sample from the `ecg [uV]` column. Both read the LAST field before. On the one real layout that is the sample column only while every row carries four fields. A row truncated after `timestamp [ms]` handed its millisecond counter over as a microvolt sample. Measured over 4000 synthetic rows: 8 truncated rows published 26977 as the sample. The recording's own range is 100 to 149.

A dropped row leaves the next row's device delta spanning two sample intervals. At 130 Hz that is 15.4 ms, under the 50 ms dropout threshold, so both rate chains folded it in as one period. The same 8 rows deflated the published rate to 129.73993 Hz, which is 2000 ppm low. The rate chains now exclude a step that spans a drop, and the parser counts each one.

`parseDeviceACC` reads X, Y and Z from the columns they name. The parser collected every finite field and read the last three before. A blank Z cell therefore handed back the three fields in front of it. Row 5 of a synthetic file published the device nanosecond counter as X in milli-g, with Y and Z each one axis out of place.

Each parser publishes what it dropped, and the adapter states the counts. The ACC leg passed a literal zero before. A headerless file keeps its positional read, so a file with no header moves no value.

Source: Tern batch 105, rows A2, A3 and A4 (board #11912, #11915).
