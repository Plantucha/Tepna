---
nodes: [ECGDex, GlucoDex, Integrator, OxyDex, PpgDex, PulseDex]
bump: patch
type: fixed
date: 2026-12-31
---

**An export names the files behind the page, and no others.** A file stayed in the record of inputs after
another copy of the same night took its place, after the ✕ of its last record in the Integrator, and after a
second glucose, food or ECGDex file in GlucoDex.

Now each such file leaves the record when the page holds nothing of it. PpgDex also names the raw file of a
headband, which it read and never named. No calculated value changes.
