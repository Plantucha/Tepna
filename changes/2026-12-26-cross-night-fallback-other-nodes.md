---
bump: patch
type: fixed
brief: none
---

This change repairs the same absence faults in four cross-night blocks.

- **GlucoDex:** the fallback block weighs a day by its covered share. Before, a day with 2 % of coverage weighed as much as a full one.
- **PpgDex and CPAPDex:** the block accepts an absent list. Before, it stopped with an error.
- **PpgDex and PulseDex:** a fallback row now keeps an absent stamp and an absent share as null. Before, the two keys were not in the row.
