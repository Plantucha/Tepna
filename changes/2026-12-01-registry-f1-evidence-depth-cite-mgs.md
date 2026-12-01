---
bump: patch
type: changed
---

A registry entry can no longer ship a grade with no source.

`codegen/dex-registry-gen.js` used to turn an absent `tier` into depth `advanced` and an absent `cite` into
the metric's own name. It now refuses both, and it refuses an unknown tier. A new test group reads every
entry of the nine node registries and checks that each one declares `evidence`, `depth` and `cite`. A
node test plants each missing field on one valid metric. The generated EEGDex registry is byte-identical.
`metric-registry.js` is not edited, so no bundle changes.
