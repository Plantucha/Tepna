---
bump: patch
type: fixed
brief: none
---

An inherited name is no longer a registry id. The label resolver of nine nodes read its tables with a plain lookup. So the labels `constructor`, `toString` and `valueOf` resolved as ids. Each took the depth `advanced` and an experimental disc, where an unknown label takes none.

The resolver now tests each key as an own key, as `MetricRegistry.entry` does. The change is the same in these eight files:

- `oxydex-registry.js`
- `ecgdex-registry.js`
- `ppgdex-registry.js`
- `pulsedex-registry.js`
- `hrvdex-registry.js`
- `glucodex-registry.js`
- `cpapdex-registry.js`
- `motiondex-registry.js`

The lookups are the raw label, the normalised label, the alias table and the label index. Each real id and each declared label resolves as before.

The ninth registry, `codegen/generated/eegdex-registry.js`, is a generated file. Its generator `codegen/dex-registry-gen.js` has the same repair, and the file comes from a new run of it.

The deny list of recording labels had the same plain lookup in all nine. With the fallback, the label `constructor` read as a denied label and lost the disc that each other unknown label gets. The deny list now takes own keys only.

The PpgDex row `beatLatency` now declares `goodDirection: ''`. The row had no direction on purpose, but the engine reads an absent field as `up`. Only the empty text declares that a row has no good direction.
