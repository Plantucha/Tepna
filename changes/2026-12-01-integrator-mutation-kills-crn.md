---
bump: patch
type: changed
brief: none
---

Two mutation-kill test groups for the survivors in Tern's batch 4 reports (2026-12-01, `MUT-integrator-longitudinal` and `MUT-integrator-tch`). The longitudinal group asserts the cross-node couplings, the empty store, the synthetic-row preference default, the per-node trend grid and the sparkline scale. The TCH group asserts the `_finite` sample check, the `keepMinCorr` and `minN` defaults, the last Allan difference and the inclusive ρ bound. Tests only: `tests/dex-tests.js`, no source change.
