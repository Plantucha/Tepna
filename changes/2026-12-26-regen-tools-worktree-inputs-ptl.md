---
bump: patch
type: fixed
nodes: [suite]
brief: none
---

The regeneration tools now build from the input files of the checkout that they run in.

- **Input files:** in a worktree, eight tools built from the input copy of the primary checkout. The ledger recorded the hash of the copy in the worktree. A changed input then gave "content unchanged" and a false record. Now the build and the hash read one file, and the copy of this checkout is first. A recording that only the corpus holds is still found.
- **`--check`:** it now compares each input with the hash in the ledger, and a difference gives exit 1. It also says when the ledger has no input to compare.
- **Count of moved fields:** a count above the limit of the list now reads "more than 30". Before, it read 31.
- **Comments:** the GlucoDex tool names its six fixtures.
