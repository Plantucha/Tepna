---
bump: patch
type: fixed
---

`wt-done` measures the tree it would remove, whatever the local git config says (WD-1, Tern batch 108).

- **A1.** The status read now passes `--untracked-files=all`. A config of `status.showUntrackedFiles=no` hid an untracked only-copy file, and the removal ran.
- **A2.** A registered tree with no directory reads `absent`, and a failed status read reads `unreadable`. Each state refuses in one sentence. Before, an absent tree read as clean in `--list`.
- **A3.** The tool knows the primary checkout by its path too. A detached primary read REMOVABLE before.
