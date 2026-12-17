---
bump: patch
type: fixed
brief: none
---

`mutation-suite --draft`, `--cluster` and `--inventory` exit 2 when the input is absent or the local model does not answer. A model that stops part way through a draft run no longer loses the drafts that the run kept. `memory-supersession` exits 2 when it examined no lead.
