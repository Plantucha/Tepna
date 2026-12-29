---
bump: patch
type: fixed
brief: none
---

The capture daemon records the range of a Polar stream, and it matches each reply to its own stream.

- **Range:** `PMDNEG.csv` has two new columns at the end. They hold the ranges that the sensor offers and the range that the start asked for.
- **Log:** one line names the wider ranges that were there. The start still takes the first range.
- **Replies:** a late reply for one stream no longer answers for another stream.
