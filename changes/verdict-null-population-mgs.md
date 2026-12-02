---
bump: patch
type: fixed
brief: none
---

Three gates no longer publish a verdict that contradicts its own population (Shrike items VRD-required-contexts-1, VRD-corpus-tier-1, VRD-write-root-1). `required-contexts` now reports `checked: 0` and `result: null` when it reads fewer than two copies, so its `NOT_RUN` object validates. `corpus-tier --json` emits `NOT_RUN` instead of a `PASS` over `checked: 0` when every tier-out file vanished or the walk offers none. `write-root-adoption` emits `NOT_RUN` with `result: null` when no tool matched a candidate shape. Each has a selftest leg. Tools only; no bundle, no DSP.
