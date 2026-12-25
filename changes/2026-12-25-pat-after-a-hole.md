---
bump: patch
type: fixed
nodes: [PAT]
---

The PAT pages keep one time axis after a hole in a recording. Three figures were wrong before.

- **Artifact gate.** It read the confidence of a second as early as the length of the hole. Beats in noise stayed in, and good beats went out. Each beat now reads its own second.
- **Overlap.** The end of a file came from its row count. A file with a long hole looked shorter than it is, and a good pair could read "NO OVERLAP". The page now gives the measured minutes that the two files share. The download also gives the length of the shared window (`overlapSpanMin`).
- **Match rate.** A beat in a hole of the foot file counted as a miss. Such a beat now stays out of the count, and the page gives the number of these beats. The download has it as `beatsInFootGap`.

On a night with a hole, the match rate can go up, and such a night can now pass the coupling limit. The made-up test night with no hole keeps its overlap, its match rate and its median.

The local tool `derive-sigma-window.mjs` had the same confidence fault and has the same repair.
