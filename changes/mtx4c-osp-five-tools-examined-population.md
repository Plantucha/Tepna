---
bump: patch
type: fixed
brief: none
---

Five tools no longer report a result over data that they did not examine. `tools/pat-mask-census.mjs` compared a held leg with a held leg after the mask became the default on 2026-12-11, so it could not see a move. It now names both legs, and it refuses a pair that does not differ. `tools/killcheck.mjs` stops when it cannot unlink a worker file, and it exits 2 when it checked no mutant.

`tools/pat-mode-posture.mjs` skips a night whose mode never moved, where it read a ratio of 1 before. `tools/cohort-fit.mjs` publishes both labelled counts, and it decides no FAIL from an absent ceiling. `tools/gap-s-sweep.mjs` publishes the paired count behind each moved share, and it exits 2 when no night gave an index. Each tool refuses a wrong number flag by name.
