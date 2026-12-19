---
bump: patch
type: fixed
---

The night back-check scans the files of the whole night. Before, it read the morning folder and its verdict counted the evening folder, so the verdict read UNKNOWN each night.
