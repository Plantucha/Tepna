---
bump: patch
type: fixed
brief: none
---

Five tools no longer report a clean result over something they did not read. The queue report exits 2 when the run pool did not read. The live-page audit gives SHORTFALL when it could not read a page. The fixture regenerator exits 2 for a node that could not look, in write mode too. The measurement walk refuses an unknown fixture name, and an absent fixture exits 2. The search requests now have a time limit of 30 s.
