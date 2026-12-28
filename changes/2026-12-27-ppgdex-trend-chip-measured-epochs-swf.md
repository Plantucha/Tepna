---
bump: patch
type: fixed
nodes: [PpgDex]
brief: none
---

The HRV trend chip of PpgDex compares only epochs that have an rMSSD. Before, an epoch with none counted as 0 ms. A steady record with lost signal could then read "declining" in red, or "recovering" in green.

The chip now names the number of epochs on each side. It needs six epochs, with two measured ones in the first third and in the last third. With fewer there is no chip. The caption of the rMSSD chart prints a dash when the record has no rMSSD.
