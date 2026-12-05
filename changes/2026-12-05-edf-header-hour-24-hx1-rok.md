---
bump: patch
type: fixed
brief: none
---

Read an EDF header start time of `24.00.00` as the next day at 00:00:00. The header parser refused it, and the night then had no start time.
