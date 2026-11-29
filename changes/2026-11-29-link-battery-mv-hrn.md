---
bump: patch
type: added
brief: MUSE-ATHENA-PROTOCOL-2026-11-14-BRIEF.md
---

Write the cell voltage the Muse fuel gauge reports as a new tail column of the LINK sidecar.

`battery_pct` is a gauge reading, and a gauge is not a voltage. The Muse read 1 % for 3 h 54 min before its cell was empty, at 3.01 V. The volts say which of the two a low percent is.

Until now `capture.py` passed `cell_mv` to the live status and the night kept nothing. The column appends at the tail, like `link_epoch` and `address` before it, so every reader keeps the positions it already reads.

A device whose protocol reports no cell voltage leaves the cell BLANK. A 0 there would read as a dead cell.
