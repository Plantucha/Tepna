---
bump: patch
type: fixed
---

**The timeline of a night does not show more coverage than the night holds.** A file that has no clock column gets its length from its row count and the configured rate. The window of the timeline did not read that length, so the coverage could pass 100 %. The window and the bars now read one rule for the length of a file.

Two files of one stream can overlap. Each bucket of the timeline added the shared seconds twice, so a thin bucket could read as captured. Each second now counts one time.

The window is 1 s wide or more. A night shorter than 1 s now shows its part of that second. Before, a file of 0.5 s showed 100 %, and now it shows 50 %.
