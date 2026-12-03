---
bump: patch
type: fixed
brief: none
---

`tools/pr-compliance.mjs` reads the changeset text at the PR head. Before, it accepted a changeset by its name only, so a 0-byte file passed (Tern batch 109 A1). A changeset now counts only when text follows its front matter. A changeset that the head does not carry does not count.

The local run with no PR context evaluates 1 check of 10. It now reports UNDERPOWERED with that count, not PASS (A2). A local finding still fails.
