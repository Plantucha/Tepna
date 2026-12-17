---
bump: minor
type: added
brief: VIGIL-OFFLOAD-AND-RETENTION-2026-07-20-BRIEF.md
---

Add `storage.prune_seals`, off by default. It deletes an old sealed night from the box after the archive proves that it holds the same bytes. The value `report` names those seals and deletes nothing. The low-disk alert now advises a smaller `keep_nights`, because a larger one frees no space.
