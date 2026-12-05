---
bump: patch
type: fixed
brief: none
---

# Petrel joins the fleet name list

Petrel started on 2026-12-05 for the Klimbat stager units. `tools/fleet-names.mjs` did not name it, so
`board-note` and `pr-open` refused `--as petrel`. The list now names petrel and the suffix `ptr`. Petrel
is an adult bird, so `ptr` is not a junior suffix. A selftest asserts all three facts.
