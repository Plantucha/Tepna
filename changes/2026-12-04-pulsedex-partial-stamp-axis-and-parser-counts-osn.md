---
bump: patch
type: fixed
brief: none
---

PulseDex keeps the time axis when one stamp does not parse, and the parser counts what it could not read. The unit is RW-1 (Tern batch 120 A1 to A3, batch 135 F1 and F2).

One unreadable stamp cell removed the whole time axis of a record. The export then had no start time, and the duration fell back to the sum of the beats. The parser now keeps each stamp that parsed. The row with no stamp keeps its interval and holds no time. `nStampAbsent` counts those rows, and `stampAbsentLine` names the file line of the first one. The time-ratio check runs between the first and the last stamp that parsed.

The parser dropped a row with a blank interval cell and counted nothing. `nCellUnread` now counts those rows. The result and the export carry it beside `nBlocked`. A row too short to hold the interval column counts as unread. Its last field is no longer read in its place.

A published 5-minute window now carries `beats`, as a refused window does. The export epoch map carries the same count.

A headerless PPI file names no blocker column, so the device veto does not run. `blockerColumnAbsent` now says so on the parse result, the result and the export. With the flag true, `nBlocked 0` is no measured zero.

The column pick for a headerless file now scores on the accepted band, 250 to 3000 ms. A slow record with a 2100 ms median picks its interval column. A cell counts as a number only when the whole cell is one, so the year of a stamp does not qualify the stamp column.

When no column qualifies, the parser reads no column. The reason starts with `rr-column-unidentified` and states the column count, the band and the row count. Before, the parser read the last column and published it as the beat series.
