---
bump: patch
type: fixed
brief: none
---

`seal_audit.py` keeps the stored seals of an audit directory that does not exist, and its verdict names that directory. `bytes_changed` reads null when a digest is absent.
