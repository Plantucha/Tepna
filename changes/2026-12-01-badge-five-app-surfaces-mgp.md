---
bump: patch
type: fixed
brief: none
---

Five `*-app.js` surfaces printed graded numbers with no evidence badge, from Shrike's Item 21 reports.

- `ecgdex-app.js` — the two validation tables now badge each row label the registry resolves. Both cards take a disc. Seven sibling chart cards already called `_chartCardBadge`.
- `hrvdex-app.js` — the review view's per-measurement table badges its two resolving columns. The KPI grid above it badged every label.
- `overdex-app.js` — the HRV-consensus block takes a disc. Its tier comes verbatim from the Integrator, which owns the same number.
- `pulsedex-app.js` — the comparison table badges each source metric. Six agreement tiles below it were already badged.
- `pulsedex-registry.js` — two aliases, so `Mean interval` and `Rate` resolve to `meanRR` and `hr`. Both entries existed all along.

Seven labels resolve to nothing, so they stay bare. A fallback disc would state a tier that no registry gave. One group of 71 assertions pins the invariant: a surface badges a label if and only if its registry resolves that label.

The `hrvdex-app.js` mutation-kill group slices named functions out of the app source and runs them. `hrvReviewView` now calls one more module-level function, so `_hrvBadge` joined that slice list. The same realm loads no `hrvdex-render.js`, which makes it the witness that the guarded alias returns an empty string instead of a `ReferenceError`.
