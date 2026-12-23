---
bump: patch
type: fixed
brief: none
---

The pull-request walker takes one lock for each live pass. A pass by hand can no longer run beside the pass of the timer. When one process holds that lock for more than 20 minutes and the board page is old, the refused pass writes the page and names the holder.
