---
bump: patch
type: fixed
brief: none
---

PpgDex: the drift windows of the pulse shape now ride the clock, not the sample count.

Before, a BLE hole moved each later window early by the length of the hole. A window with fewer than four beats got no row, so the drift chart drew one line across the hole.

Now each window starts at a multiple of 60 s on `relSec`, and `tMin` comes from the clock. A window that a hole cuts keeps its value and gives `coveredSec` beside it. A window with no value keeps a row with null values and a `reason`: `window-in-a-hole` or `under-four-beats`.

A record with no `relSec` gives the same rows as before. The drift chart counts only the rows with a value against its floor of three (Tern #22992, Lark #22987).
