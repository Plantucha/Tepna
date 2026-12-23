---
bump: patch
type: fixed
---

The pull-request walker no longer loses a row closure that waits. It read the `Residue-fixed:` lines of the 30 newest merges only, and a closure waits while a ready pull request has checks in progress. On a busy day the merge could leave that window first, and the row then stayed `OPEN`. The walker now remembers each closure that it planned and did not write. It also remembers a declared row that is not on main yet.
