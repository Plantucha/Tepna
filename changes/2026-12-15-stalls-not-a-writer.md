---
bump: patch
type: fixed
brief: RESIDUE.md
---

A stall row in a finished night no longer raises the alert "a finished night is held open".

- `nightarchive._BOX_DERIVED` now takes `diskguard.NOT_ACTIVITY` in. Thus the archive and the disk guard read `STALLS.jsonl` the same way.
- A daytime deploy restart can stall the loop for more than 500 ms. The sampler files that row into the last night folder, and the archive then named that night as held open.
