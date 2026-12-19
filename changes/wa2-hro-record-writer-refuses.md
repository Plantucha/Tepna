---
bump: patch
type: fixed
brief: WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md
---

Refuse a run of `tch-reference-record` with `--out` or `--js` from another checkout. Both paths joined the root of the tool, so such a run wrote two tracked files into the wrong tree. Sixteen other tools now state in their header why they take no guard.
