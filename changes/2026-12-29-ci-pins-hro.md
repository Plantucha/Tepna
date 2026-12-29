---
bump: patch
type: fixed
brief: none
---

The CI takes each action by its commit hash and not by a tag.

- A tag can move to other code. The release name stays beside each hash, and Dependabot raises both.
- Each workflow now states a token that can only read.
- The secret scan installs one fixed version of `detect-secrets`.
