---
bump: patch
type: fixed
brief: none
---

`tools/commit-shape.mjs` no longer reports a clean scan over a population that it did not read (Tern batch 109 CS-2).

- A `--range` that holds 0 commits refuses with exit 2. Before, it printed a ✓ over nothing (A3).
- A commit that removes changesets is a release only when `suite.manifest.json#version` moves. Before, a touched ledger file counted as a bump (A4).
- A changeset renamed out of `changes/` now joins the population as a removal (A5).
- The tool reads `git show -z`, so a path with a special byte stays verbatim. A top-level add with no size read reads `unmeasured`, never clean (A6).

On the history of `origin/main`, the scan still reads 106 releases, 7 exempt commits and 0 flagged commits.
