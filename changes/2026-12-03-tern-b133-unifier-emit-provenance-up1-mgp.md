---
bump: patch
type: fixed
brief: none
---

Every emit of the shared signal path names the build that computed the number, or names why it cannot.

`data-unifier-app.js` hands each frame to `SignalOrchestrate.emitNodeExport`. That dispatcher sends the frame to one of eight per-signal emits. Each emit built its option object from the kernel and the ingest block alone. So the computing node fell back to its own default and wrote `schema.provenance: null`.

The result: a number computed in the unifier realm reached the fused export with no record of the code that produced it. The same intervals exported from the node's own page carried a build stamp. Two hosts gave one number two levels of attribution, and no artifact said so.

- Seven emits now pass the host's stamp. The CPAP emit passes none on purpose, because its shared builder reads the module out of its own realm.
- `Data Unifier.src.html` and `OverDex.src.html` load `ganglior-provenance.js`, ahead of the orchestrator. The module installs its read hook at load, so it has to run before the first ingest.
- Where no module loads, the block is not a bare null. It carries the named reason `provenance-module-unloaded`, and keeps `buildHash`, `generated` and `inputs` present and null beside it.
- `hrvdex-dsp.js` writes the `provenance` key its six sibling builders already write. HRVDex wrote no key at all, so the option would have been dead on that one node.

The HRVDex compute closure moves, so the two corpus-backed HRVDex fixtures were re-verified. The goldens hold `provenance` as a volatile key, so no fixture content moved.

The new suite group adds 41 assertions. It covers the stamp, the named reason, the deliberate CPAP omission, the HRVDex key, and four source legs.
