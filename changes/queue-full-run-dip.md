---
bump: patch
type: changed
---

The merge queue asks each batch for a green `full-run` of its own.

- `.mergify.yml` gets `merge_conditions` with the one line `check-success=full-run`. A skipped `full-run` does not satisfy it.
- `max_checks_retries: 1` makes Mergify build a draft batch for each PR. A first PR that is up to date no longer merges with no batch run.
- The comment in the file gives the reason for each key.
- No user-facing surface changes. A red batch gets one retry before its PRs leave the queue.
- `tools/release-land.mjs` waits 190 minutes for the queue, not 100. The sum now holds the one retry, and its selftest reads the three keys.
