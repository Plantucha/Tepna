---
bump: patch
type: fixed
---
The Nights list no longer shows a derived tool as ready on a file that holds no row. A file of 0 bytes is in no cell. A required file must hold one stamped row, so a header alone makes no tool ready.

The CPAPDex cell gives the recorded hours of the night: the sum of the mask sessions. `primaries` holds the number of session files in that sum. Before, the cell gave the hours of the longest session only.

PulseDex, MotionDex and PPGDex read their hours from the next stream of the analyzer when the Verity stream gives none. A night of chest strap and ring showed "not measured yet" in the three cells before.

A row with an ISO stamp out of range, such as `22:61:00`, is a row with no stamp. Before, one such row stopped the full list.
