---
bump: patch
type: fixed
brief: none
---

Three tools read the tracked folds of the checkout they run in: the settle-time gate, the fold-generation ledger and the deep-sleep flow join. In a worktree they read the folds of the primary checkout. So a branch with new folds could pass the local gate and fail in CI.
