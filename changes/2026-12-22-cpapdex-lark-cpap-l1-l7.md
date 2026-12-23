---
bump: patch
type: fixed
brief: none
---

Correct seven CPAPDex readings.

A rise of SpO2 that lasts 30 seconds or less no longer counts as a desaturation. A longer rise still can. The oximeter file supplies its own start time and length. The 30-day compliance reads the last 30 calendar nights and states how many of them it holds. Two low indices give no AHI to ODI warning.

Each periodic-breathing span has its own event at its own time, and the night comparison tool reads the new events. A slow pressure drift is not a step, and a late step has its true date. The I:E ratio is the median over the breaths.

One band table now grades each value on the hero, the tiles, the summary, the metrics table and the guide. A value on an edge belongs to the worse band. RERA, flow-limited and snore values have no colour, because no cut-point has a source. A respiratory rate of zero is no longer green.

The page counts and names each annotation text that it does not know. The export has two new fields for them, so stored exports differ. A file with an unreadable header date gives that reason.
