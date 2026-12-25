---
type: fixed
bump: patch
---

The LINK sidecar now has one row at each connect and at each disconnect, with the time of that change. Before, the
poller wrote a row about each 25 s and stopped for each pull. In five nights, 19 of 60 reconnects had no row that
showed the drop. The new last column `event` is `connect`, `disconnect` or blank. The timeline, the adapter
comparison, the reconnect baseline and the PAT stability tool skip the new rows, so old nights and new nights stay comparable.

The battery quality study now finds the LINK columns by name. Since 2026-11-30 it had skipped each row of a newer
file. It also names each LINK file with a header that it does not know.
