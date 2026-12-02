---
bump: patch
type: changed
---

The walker now readies up to eight green drafts, and Mergify merges up to eight PRs in one batch.

Both limits were four. The owner raised them to eight on 2026-12-02, because merges were the fleet's bottleneck. Kestrel measured 98 merges in the 24 h before the change, with 28 PRs open. One serial batch of four per CI cycle held a backlog of about seven hours. `CLAUDE.md` §5, the `land-through-the-queue` skill, `.mergify.yml` and `tools/pr-walker.mjs` (`CAP`) now state eight.
