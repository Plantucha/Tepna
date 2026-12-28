---
bump: patch
type: fixed
brief: none
---

**PulseDex, PpgDex and ECGDex say which part of a split recording is absent.** A file name such as `_part02of05` states how many parts there are. Before, a drop without one part gave a merged recording and no message. The page now names the recording and the absent parts, and the line stays until the next drop.

The merge also removed the first line of each later part without a look. A part with no header lost one row of data. The merge now removes that line only when it is a header.
