---
bump: patch
type: fixed
brief: none
---

GlucoDex reads a food log with 12-hour times, such as 6:30 PM. Before, it lost each meal of such a file and still showed a green tick.

The status line now states how many rows could not be read. A file that gives no row shows an error, and the page keeps the log it had.
