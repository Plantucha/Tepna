---
bump: patch
type: fixed
brief: RESIDUE.md
---

WXT-9: five trio and census tools refuse what they cannot measure (Shrike 725, 730, 731, 747, 748).

- `tools/trio-batch.mjs` exits 1 on a SHORTFALL or FAIL fold. It counts the prior outputs that it clears before a refold.
- `tools/trio-batch.mjs` reads each RUNS sidecar through the shared reader and prints its validity line.
- `tools/trio-fold-validity.mjs` counts the fragments that carry no sidecar, and its reason names them.
- `tools/trio-power-headless.mjs` clears the stored checkpoint before the page loads. It refuses a result that was on the page before the click, and a result with the wrong trial count.
- `tools/wearable-sync.mjs` exits 1 when the walk finds no capture beside ledger nights. Its population counts ACC captures only, and it counts each grid file that it drops.
- `tools/wild-anchor-census.mjs` measures one capture once across groups and roots. A directory that the walk could not examine holds the verdict at SHORTFALL. A run in which the spine refused every axis does too. A `--limit` that is not a positive integer refuses.
