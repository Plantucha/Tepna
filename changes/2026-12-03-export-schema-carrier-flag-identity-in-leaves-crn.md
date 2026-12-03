---
bump: patch
type: fixed
---

The share scrub now keeps the PpgDex carrier flag and a top-level node name. It also removes identity keys inside a metric bag (ES-1, Tern batch 89).

- **F1.** The scrub dropped `schema.multiSession`. The Integrator unwraps `sessions[]` only when that flag stands, so a scrubbed two-session PpgDex export read as one record with no events. `ALLOW.schema` now declares the flag.
- **F2.** `ExportSchema.SCHEMA_PRESENCE` states which `schema` keys the validator needs: `name` and `node`. An absent `version` gives a warning, and every other declared key is optional. A test holds `validateNodeExport` to this list key by key.
- **F3.** A declared leaf passed whole. A serial or a file name inside `stats`, `measurement` or event `meta` therefore survived with an empty report. Now `device`, `serial`, `inputRef` and `sha256` leave a leaf at any depth, and `scrubDropped` names each one by its dotted path. None of the 605 committed envelopes carries one of these keys inside a leaf.
- **F4.** The validator accepts a top-level `node` and `bus`, but the scrub dropped both. A valid export therefore left the app as an invalid one. `ALLOW.envelope` now declares both keys.
