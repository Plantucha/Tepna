---
bump: patch
type: fixed
brief: none
---

The queue doctor names a conflicted PR when its checks never started. Before, that PR got no line and `--report` ended with 0.

- A required check that never reported now gets a line with its idle time. After 60 minutes it counts for the exit.
- The red log writes `CLEAR` only when the failed check passed, or when the PR closed. An unread PR and a re-run keep their row and its first date.
- An unknown argument stops the tool with exit 2. Before, `--help` started the run that updates a PR.
- A head with no checks is now an empty list and not a read error. A draft no longer stops the update of another PR.
- A green PR that GitHub blocks has its own line. A merge bot with no merge in 24 hours reads as not known.
- The queued pool is read over all its pages. `--dry-run` and `--report` no longer write the red log.
- `--selftest` runs the rules on made-up input. The first line of a report always has the count of open PRs.
