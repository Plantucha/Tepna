---
bump: patch
type: fixed
brief: RESIDUE.md
---

The live-surface audit no longer reports a pass over a page it did not read (Shrike 576).

- The audit excludes a page that another host served after a redirect, and the reason names both hosts.
- The audit excludes an empty page with http 200, and never checks it.
- A run with `--fetch` that examined no page exits 2, not 0.
- A transport error keeps its cause, such as `ECONNREFUSED`.
- The header says that a pass covers offsite loads only, and no evidence badge.
