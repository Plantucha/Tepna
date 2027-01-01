---
bump: patch
type: fixed
brief: none
date: 2027-01-01
---

**The Integrator no longer says "no overlap" for an oximeter file with one reading.** When that reading lies inside
the heart recording, the two files share time, but nobody knows how long. The note of the finding and the small tile
said "no recorded overlap" and "0 h overlap". They now say that the length of the shared time is not known.

The export gives the reason `overlap-length-unknown` in `apneaNullModel.reason` for this case. Before, it gave
`no-overlap`. Two files that share no time keep `no-overlap` and 0 h. No index and no evidence grade changes.
