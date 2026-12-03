---
bump: patch
type: fixed
brief: none
---

The walker runs the regen and the provenance gate before it restores the bundles. WK-2 ran them after, so a PR that moved a spine source always read GATE A drift.
