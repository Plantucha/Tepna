---
bump: patch
type: changed
brief: VIGIL-OFFLOAD-AND-RETENTION-2026-07-20-BRIEF.md
---

The 31-day stitch writes each combined file once and links it into every tool folder that needs it. Six tools share five inputs, and each tool wrote its own full copy. On a disk without links, the stitch writes the copy as before.

The disk card counts a file with two names once, so the size of the derived tree is the space that the tree holds.
