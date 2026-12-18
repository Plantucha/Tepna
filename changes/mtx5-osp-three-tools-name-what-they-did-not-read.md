---
bump: patch
type: fixed
brief: none
---

Three tools state what they did not examine (Shrike reports 500, 502 and 509). `tools/assertion-strength.mjs` no longer lists a string position against 0 as a numeric bound. It prints the number of `T.ok` calls that span more than one line, and it exits 2 when a model call fails. `tools/beat-capture-recapture.mjs` gives no table when the sources share no stretch of time, or when too few beat pairs give a pulse arrival time. That time read 0 ms before.

`tools/cgm-variability-check.mjs` gives no CV for a single reading, and it counts the rows with no glucose. Each wrong number flag gives exit 2.
