---
bump: patch
type: fixed
brief: none
---

A profile edit in PulseDex now changes the metrics table and the summary CSV too. Before this repair, the edit changed the VO₂ value on the cards only, so the page and its CSV gave two answers. A loaded PulseDex export also gives the correct cause for a refused HRV. It blamed a clock seam for a record with a long hole and for a record where all intervals are the same.
