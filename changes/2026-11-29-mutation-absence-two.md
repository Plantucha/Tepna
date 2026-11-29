<!-- SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
nodes: [capture-host]
brief: none
---
Two §∅ fixes in the mutation program. `mutation_diff.proc_start_ticks` returned `None` both for a
process that is gone and for a `/proc` entry it could not read or parse, so `owner_is_live` read a
failed probe as a proven-dead owner, and the prune then took a LIVE session's 536 MB scratch at the
120 s floor rather than the 86400 s one; a `PROC_UNREADABLE` sentinel restores the distinction, and the
held reason now names which unknown it is. `mutation_sweep.sweep_verdict_fields` counted a module
whose run never started as `checked`, so the population block claimed the run had examined it while
the prose beside it said the opposite; never-started records now sit in `excluded`, and a sweep where
every module failed to start reads `NOT_RUN` rather than `NOT_APPLICABLE`.
