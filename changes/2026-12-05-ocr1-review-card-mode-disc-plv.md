---
bump: patch
type: fixed
brief: none
---

The OxyDex review card reads the multi-night trend from the crossnight envelope. It prints the
mean from `central.mean` and the trend word from `trend.label`, where it printed `—` and
`[object Object]`. The PulseDex mode confidence reads its `heuristic` disc from a new
`modeConfidence` registry entry, not from a render literal.
