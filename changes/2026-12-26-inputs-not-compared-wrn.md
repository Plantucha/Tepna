---
nodes: [CPAPDex, ECGDex, EEGDex, GlucoDex, HRVDex, Integrator, MotionDex, OxyDex, PpgDex, PulseDex]
bump: patch
type: fixed
---

**The provenance of an export says how many files nobody compared.** Two files with one name, size and modified time could count as one input, and the export did not say so.

- The page now compares a read with all earlier reads of its kind. Before, a byte read after a text read had no comparison.
- `inputsNotCompared` in `schema.provenance` counts the files that look like a listed input and have no answer. They have its name, size and modified time.
- The reasons are a hash that is not ready, a hash that failed, a call with no content, and reads of two kinds.
- The key is absent when there is no such file, so an ordinary export keeps its shape.
