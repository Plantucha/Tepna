---
bump: patch
type: fixed
nodes: [PulseDex]
---

PulseDex compares a recording with the earlier measurements of your log only. Before, it read the last rows of the log at any date. Thus an old recording stood against later days, and a recording that the log already held stood against itself. The rMSSD ratio, "vs prev", the SDNN score and both trend chips now use the same earlier rows. A row with no readable date does not count. When no comparison is possible, the page names the reason.

A log cell in quotes keeps its comma. Before, a tag such as "calm, rested" moved each later number one column to the right, and the updated log held the moved numbers. A row whose cell count differs from the header keeps its date and gives no number. The load message counts such rows, and the updated log holds their original lines. If such a line fits the wider header of the updated log by chance, only its date goes into that log. The export message counts those rows.

The chip that counts low readings now shows rows of rows, and the span in days beside it. The Welltory table finds the row of the day for each date form that the page reads.
