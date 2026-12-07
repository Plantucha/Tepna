---
bump: patch
type: fixed
brief: none
---

The EEGDex summary names the epochs it scored beside TST and SE. The analyzable tile printed the whole-night epoch count, and the efficiency tile printed no count at all. A share over one scored epoch of 960 then read like a share over the night. One builder now draws the three sub-lines for the summary and for the self-ingest review. An uncounted population reads as a dash, because a night that scored nothing has a count of 0 and the two must not read alike.
