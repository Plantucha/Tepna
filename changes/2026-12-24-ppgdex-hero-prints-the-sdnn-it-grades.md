---
bump: patch
type: fixed
---

**The PpgDex hero prints SDNN with its one decimal.** Before, the hero printed SDNN with no decimal, and it graded the value that it did not show. An SDNN of 49.6 ms read "50" in the warn colour, beside a limit of 50. Now the hero prints 49.6, so it shows the number that it grades.

The DSP rounds SDNN to one decimal (`r1n`), and the tile and the bench card already show that decimal. The grade does not change. The edit is in a render file, so `computeHash` of PpgDex stays `01bdff32b056`, and the export does not change. The `manifestHash` moves from `8d9a39a923ac` to `bfa6bc4a7b90`.
