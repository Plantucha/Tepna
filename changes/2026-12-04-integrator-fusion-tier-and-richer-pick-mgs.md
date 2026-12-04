---
bump: patch
type: fixed
---

The Integrator no longer grades an unknown tier as experimental, and it picks the richer of two observers on stated evidence (IFS-1, residue row `2026-12-01-four-integrator-fusion-sites-weigh-an-absent-input-as-a-number`).

`fusePeriodicBreathing` multiplied an observer's confidence by `PB_TIER_WEIGHT[tier] || 0.6`. A tier the table does not know took the experimental weight, on a grade nobody stated. The lookup now reads the table by own-property. An observer with no weight contributes nothing, as one with no confidence does. Today every observer writes a known tier, so no published number moves.

The fusion keeps the richer of two recordings of one node in one night. The pick read an absent episode count as 0. Two ECGDex recordings carry no episode count, so file order decided. A stated count now beats an absent one. Two absent counts compare on `cvhrIndex`.

`computeHash` moves for the Integrator bundles, so I regenerated their fixtures.
