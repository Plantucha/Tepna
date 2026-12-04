---
bump: patch
type: added
---

`tools/ci-flake-census.mjs` tells a flaky CI failure from a deterministic one (FL-1, decision #12579).

- A failed attempt is a flake only when a later pass on the same commit ran the gate job. A draft run skips the gate job and still concludes `success`. So a run conclusion alone overcounts flakes.
- The tool gives each cancel one of four causes: supersede, no runner, held open, or mid-step. A mid-step cancel names its step.
- The result carries the job queue time for unit RB-1.
- The verdict states its criterion first: flakes over failed attempts at most 0.10. Above that share, an automatic retry rescues more than it wastes. Fewer than 20 failed attempts is UNDERPOWERED.
- The tool changes no workflow. `--verdict-sample` and `--selftest` need no network.
