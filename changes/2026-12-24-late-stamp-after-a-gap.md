---
bump: patch
type: fixed
brief: none
---

The Verity survey keeps the frames that follow a long gap when payload bytes look like a much later stamp. Before, one such stamp hid each true frame behind it, and the count could read 1.
