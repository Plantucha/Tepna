---
bump: patch
type: changed
---

The diff-scoped mutation gate of `capture-host` ends before the merge queue stops its batch. The tool has a new limit of 55 minutes for the full step, with the clean test runs in it. The mutation limit `GATE_BUDGET_SEC` goes from 7200 s to 3300 s, and the limit of the CI job goes from 180 to 65 minutes. The queue limit stays at 90 minutes.

A refusal now names the limit and gives the step time, the mutation time and the time of the clean runs. A clean run has a cap also: the rest of the step limit. One new test reads the three files and holds the order of the limits.
