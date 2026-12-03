---
bump: patch
type: fixed
brief: none
---

Four HRVDex outputs said the wrong thing over an absence (Tern batch 80, rows A4 to A8).

Both view exports wrote a file over no row. An empty scope wrote a 55-column header and no data row, or a bare `[]`, under an `undated` name. The status line kept reading the last successful import. An empty store was worse. The view builder reads the last row's stamp before any length test, so the click threw and the page said nothing.

Each view export now tests the store and then the view. It names which one is empty and writes no file.

A load that found no parseable row left the progress bar at 10 percent, which reads as a load still in flight. A read error had no arm at all. Every load now ends the bar, and a read error names the file it could not read.

The bus export stamped a success glyph on zero events and told the reader to fuse the file. A healthy ledger scores no event. The line now names the two rules that found no row, and it says the file still carries the measurement table.

The event timeline printed a confidence beside each impulse and carried no disc. The tier is a fact of the event, so the disc comes from the event meta. An event that names no tier, or one outside the published ladder, gets no disc.

An export with no measurement table read "0 measurements" above events that came from measurements. The header now names the absent table and counts the events it does carry. The key-metric cell prints a dash.

Source: Tern batch 80, rows A4, A5, A6, A7 and A8 (board #11710, #11717).
