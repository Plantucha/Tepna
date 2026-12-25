---
bump: patch
type: fixed
---

**`tools/run-check.mjs` refuses a flag that it does not know.** It ignored such a flag and started the full gate, so `--help` and `--step=lint` ran all 86 steps. It now exits with 2 and lists the known flags before a step starts. It also refuses `--steps` with a space, an empty list and a second `--steps=`. The form `--steps=lint` does not change.
