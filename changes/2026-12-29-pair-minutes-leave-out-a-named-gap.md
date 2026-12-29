---
bump: minor
type: fixed
nodes: [Integrator]
brief: INTEGRATOR-GAP-AWARE-OVERLAP-FOLLOWUPS-2026-07-28-BRIEF.md
---

The minutes that two recordings share no longer count a gap that a file names. Before, a pair with a 20 minute gap in the ECG showed the full time. The time that all sources share did not count the gap. Now the two agree.

For a file that names a gap, these export values can become smaller: `window.overlapMin`, `window.overlapUnionMin` and `window.pairwiseSumMin`. When two files share time only in a gap, the Integrator says that they share no time, and it makes no joint finding from them.

A file such as an HRVDex export can hold readings with no length. For such a pair the page shows "length unknown", and these export values are `null` when no other pair has a known length. They are not 0. This is also true for a file with one reading, which the page called "none" before. The main line then says that the recordings share time of unknown length.

`window.intersectionMin` and `window.intersectionSegments` were 0 when the sources shared only readings with no length. They are now `null`. A true absence of common time stays 0.

The export has a new key, `window.pairsLengthUnknown`. It counts the pairs that share only readings with no length. The key is there only when the count is above 0. When a total leaves out such pairs, the main line of the page says so.

When the times of two files cross but one file has a gap there, the page now says that they share no recorded time.

A GlucoDex file can say that its gaps are unknown. A pair with such a file now shares time of unknown length when the times of the two files cross.

The time line shades each shared stretch and leaves the gap clear. A file that names no gap keeps its values.
