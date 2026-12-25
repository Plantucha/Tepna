---
bump: patch
type: fixed
brief: none
---

An inherited name is no longer a registry id. The label resolver of eight nodes read its tables with a plain lookup. So the labels `constructor`, `toString` and `valueOf` resolved as ids. Each took the depth `advanced` and an experimental disc, where an unknown label takes none.

The resolver now tests each key as an own key, as `MetricRegistry.entry` does. The change is the same in these eight files:

- `oxydex-registry.js`
- `ecgdex-registry.js`
- `ppgdex-registry.js`
- `pulsedex-registry.js`
- `hrvdex-registry.js`
- `glucodex-registry.js`
- `cpapdex-registry.js`
- `motiondex-registry.js`

The four lookups are the raw label, the normalised label, the alias table and the label index. Each real id and each declared label resolves as before.

The EEGDex registry is a generated file and does not change here.

The PpgDex row `beatLatency` now declares `goodDirection: ''`. The row had no direction on purpose, but the engine reads an absent field as `up`. Only the empty text declares that a row has no good direction.
