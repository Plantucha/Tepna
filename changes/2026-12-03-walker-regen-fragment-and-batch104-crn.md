---
bump: patch
type: fixed
---

The PR walker now regenerates a node after a rebase that touched its provenance fragment (WK-2), and it reports four absences from Tern batch 104.

A rebase resolves a fragment to the copy on main, which loses the branch's output hash. The walker now runs the node regenerator and the provenance gate, and it pushes only on green.

A stopped main regen stays on the page as an alert. The walker names an unreadable merge stamp and no longer stores `old`. An empty check list reads `stuck`. An empty read says so.
