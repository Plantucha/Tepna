---
bump: patch
type: fixed
brief: none
---

Seven gate modes that take a base ref now read the old side at the merge base, not at the tip of that ref. Before, each entry that main removed after the branch point read as an addition of the branch. The gate then failed a branch that did not touch it. Five modes are the `--base` runs of `bus-conf-provenance`, `paper-claim-markers`, `paper-reference-use`, `brief-header-claims` and `brief-verified-by`. The other two are the modes of `residue-cite-drift`.

If git finds no merge base, the gate says that it could not judge. In that case `bus-conf-provenance` and `paper-reference-use` now exit 2, and they exited 0 before. The new library `tools/merge-base.mjs` holds the one lookup.

`residue-ids` read the merge base before, but it fell back to the tip when git found none. Each row that main added then read as a row that the branch removed. It now exits 2 there and says that it could not judge.

The self-test of `tools/residue-ids.mjs` no longer reads the `GIT_*` variables of its caller. With `GIT_DIR` set to a linked worktree, it set `core.bare = true` in the shared git config, and each checkout stopped.
