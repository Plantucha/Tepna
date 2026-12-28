---
bump: patch
type: fixed
brief: none
---

**The PulseDex, PpgDex and ECGDex exports say which parts of a split recording they hold.** A file name such as `_part02of05` states how many parts there are. The page named an absent part, and the export did not. The export now has `recording.fileParts`: the number of parts in the results, the total, the absent parts and the refused parts. A recording that is not split has no such field, so its export does not change.

**A part that is in a drop twice counts once.** The merge joined both copies, so each row of that part was in the results two times. Now two equal copies are one part. If the copies differ, the results use no copy, and the page and the export name the part. Copies that differ only in the line ends also count as different.
