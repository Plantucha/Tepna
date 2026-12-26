---
nodes: [CPAPDex, ECGDex, EEGDex, GlucoDex, HRVDex, Integrator, MotionDex, OxyDex, PpgDex, PulseDex]
bump: patch
type: fixed
---

**The provenance of an export says how many files nobody compared.** Two files with one name, size and modified time could count as one input, and the export did not say so.

- A read is now compared with all earlier reads of its kind. Before, a byte read after a text read was compared with nothing.
- `inputsNotCompared` in `schema.provenance` is the number of files that have the name, size and modified time of a listed input and no answer. The reasons are a hash that is not ready, a hash that failed, a call with no content, and reads of two kinds.
- The key is absent when there is no such file, so an ordinary export keeps its shape.
