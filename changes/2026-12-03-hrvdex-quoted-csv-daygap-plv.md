---
bump: patch
type: fixed
---

The HRVDex summary reader keeps a quoted comma in its cell, and the day-to-day delta counts calendar days (HS-1, Tern batch 139 F1 and F2).

A bare comma split cut a quoted note such as `"felt ok, tired"` in two. Every later cell then moved one column, and a blank rMSSD cell read the SDNN value. The reader now uses a node-local quote-aware split. A row whose cell count differs from the header refuses, and `rowsDropped.fields` counts it. A trailing comma is not a column. A number cell that keeps a comma refuses, because `parseFloat` read only its integer part.

The day-to-day rMSSD delta took its gap from the rounded elapsed time. Two readings of one date 12 h to 36 h apart thus read as consecutive days, and the delta was the within-day difference. The gap now reads the calendar-day keys of the floating `tMs`, so one date gives 0 and refuses.

The HRVDex trend chart now draws the reference bands that its caller passes (Tern batch 144 F1). A chart plugin fills each band, clipped to the chart area, before the line draws. The SDNN tile prints the count behind its 7-day baseline, or says that no count exists.

The KPI strip no longer counts a whole-night row that starts before 10:00 as a morning reading (Tern batch 152 F1). It reads the `d_all_night` flag, which the DSP already publishes. The HRV Score tile now prints the day of the row it draws, not a constant "Today" (Tern batch 152 F2).
