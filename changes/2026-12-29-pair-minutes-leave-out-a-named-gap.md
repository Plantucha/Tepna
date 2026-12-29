---
bump: minor
type: fixed
nodes: [Integrator]
brief: INTEGRATOR-GAP-AWARE-OVERLAP-FOLLOWUPS-2026-07-28-BRIEF.md
---

The minutes that two recordings share no longer count a gap that a file names. Before, a pair with a 20 minute gap in the ECG showed the full time, while the time that all sources share did not count the gap. Now the two agree.

For a file that names a gap, these export values can become smaller: `window.overlapMin`, `window.overlapUnionMin` and `window.pairwiseSumMin`. When two files share time only in a gap, the Integrator says that they share no time, and it makes no joint finding from them.

A file such as an HRVDex export can hold readings with no length. For such a pair the page shows "length unknown", and these export values are `null` when no other pair has a known length. They are not 0.

The time line shades each shared stretch and leaves the gap clear. A file that names no gap keeps its values.
