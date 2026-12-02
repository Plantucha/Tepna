---
bump: patch
type: fixed
---

The CPAP shadow runner now has tests for its unreachable row, three log lines and sidecar file (Tern batch 39, M6).

The MUT sweep left survivors in `cpap_shadow_runner.py`. The new tests pin the `host_ms` of the unreachable row on both failure branches. They also pin the debug and warning lines, the fresh-file test and the newline mode of the sidecar. One test now expects `ValueError` only, where it also accepted `TypeError`.
