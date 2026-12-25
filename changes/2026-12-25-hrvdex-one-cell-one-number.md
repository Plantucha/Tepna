---
bump: patch
type: fixed
---

**HRVDex refuses a cell that holds more than one number.** A total power of `3 245` read as 3, because the reader stopped at the space. A cell such as `60-70` read as 60. Each one is now an absent value. A unit after the number, such as `60 ms`, still passes.

**A negative vendor score is an absent score.** The export left it out, but the page used it. A stress of -1 gave an infinite welfare index.
