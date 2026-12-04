---
bump: patch
type: changed
---

The walker opens one regeneration PR per 180 min, not one per source merge (RB-1, owner decision via Kestrel #12492).

- Each regen PR takes a queue slot and a full CI run. The 300 merges of 2026-12-01 to 12-04 hold 33 regen PRs, 11 per 100 merges.
- `regenDecision` now waits while the last opening is under `REGEN_WINDOW_MIN` old. The wait line names the next slot. A pass that opens nothing starts no window.
- A replay of those merge times gives 6.7 regen PRs per 100 merges at 180 min. Main's built outputs then lag source for about 100 min more. CI's build-first step still judges every PR on a fresh build.
- An unread clock or an unrecorded opening starts no wait, so the window can only delay a build.
