---
bump: patch
type: fixed
brief: none
---

`tools/absence-regression.mjs` now reads the branch against its merge base with `origin/main`. Before this change, the gate compared the branch with the tip of `main`. A line that `main` removed after the branch point then read as an addition of the branch. When #6717 removed a `|| 0` line, every branch behind it failed this gate for a line it never wrote.

The full-tree scan keeps its range, because its base is the empty tree and has no merge base. Three new selftest legs build a real repository and pin both forms.

`tools/xss-sink-gate.mjs` read the same two-dot range, so a sink that `main` removed read as a sink the branch added. It now reads the merge-base range too, with the same three selftest legs.

Fleet-Session: Crane
