---
bump: patch
type: fixed
brief: none
---

The paper on age and apnea in HRV now holds the run with a term for nights on CPAP. The apnea slope moves from −2.3 to −1.4 ms per 10 events/h, because the old model put a part of the therapy gain into it. The age slope and the two screening results do not move. The confidence intervals now group the nights by person.

`tools/analysis-rerun.mjs` now refuses a page that was not built from the present source, and it exits 2.
