---
bump: patch
type: fixed
---

The PR walker no longer spends its one requeue while Mergify still bisects a failed batch. A `Checks aborted` title now gets a probe. A probe waits 10 minutes between sends, stops at six per head, and spends no requeue. Only a `Dequeued` title spends the budget. A ready PR that Mergify dequeued, with no requeue left, goes back to draft with one alert, and its pool slot frees. The head stays in draft until a coder pushes a new one. #6233 held a pool slot for two days.
