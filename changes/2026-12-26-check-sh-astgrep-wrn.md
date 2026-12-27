---
bump: patch
type: fixed
---

**The capture-host gate now runs the house rules that CI holds a merge on.** `capture-host/check.sh` did not run `tools/astgrep-gate.mjs`, so a change could pass here and fail there. It is a blocking step now. An absent `ast-grep` reads as NOT_RUN, never as a pass.
