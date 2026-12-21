---
bump: patch
type: fixed
brief: none
---

Refuse a ring raw file under 150 Hz as `ring-reply-gapped`. Its replies kept only part of their rows, so the rows join across a hole.
