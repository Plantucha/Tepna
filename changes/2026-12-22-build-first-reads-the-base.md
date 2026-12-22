---
bump: patch
type: fixed
brief: GENERATED-OUT-OF-PRS-2026-10-20-BRIEF.md
---

A PR can leave `provenance/<App>.json` to the regeneration pass in each CI job. The suite shards and `browser-gates` fetched one commit only, so the build-first step could not read the base of the change and refused the PR. Both jobs now fetch two commits. Where `origin/main` is absent, `tools/pr-walker.mjs` takes the first parent of the merge commit as the base.
