---
bump: patch
type: fixed
brief: none
---

The pull-request walker takes one lock for each live pass. A pass by hand can no longer run beside the pass of the timer. When one process keeps that lock for over 20 minutes, the refused pass names it on the board page.
