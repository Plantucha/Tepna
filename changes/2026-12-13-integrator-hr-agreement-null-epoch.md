---
bump: patch
type: fixed
brief: RESIDUE.md
---

The Integrator HR agreement check now reads an epoch with a null heart rate or a null time as absent. Before, it used the global isFinite, and isFinite(null) is true. An unmeasured epoch then voted as 0 bpm or at instant 0, and the false disagreement blamed a node. Two new legs pin both cases, and the committed Integrator fixtures keep their content.
