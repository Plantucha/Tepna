---
bump: patch
type: fixed
---

EEGDex divides the flat and rail shares by the samples its census examined (EN-1, Tern batch 199, F1).

The census breaks each run at a hole, so the flat and rail counts held finite samples only. The shares divided by every sample, holes included. A half-hole record read half its true flat share. An all-hole record read 0, which says the channel never flatlined.

`flatPct` and `railPct` now divide by the finite count. With no finite sample, both read null with the reason `no-finite-sample`, and the quality cells carry that reason in place of `no-census`. The per-epoch `flatShare` and `railShare` follow the same rule.

A hole-free record reads the same as before.

`computeHash` moves for the EEGDex bundle, so I regenerated its fixtures.
