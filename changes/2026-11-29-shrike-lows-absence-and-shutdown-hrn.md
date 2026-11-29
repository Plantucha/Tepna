---
bump: patch
type: fixed
brief: none
---

Three capture-host reads that answered with something other than what they measured.

A marker with a non-UTF-8 byte raised out of `load_day`, and the raise ended the
daily CPAP spool pull at coroutine entry. It now reads as unreadable, with `None`
and a reason.

A stall still open at shutdown died with the sampler's own loop, so it sat in no
row and in no counter. The sampler now publishes it on the way out, marked
`truncated`.

`config_root` answered `/` for a config that names no `root:` key, and the trial
printed that filesystem's free space as the capture root's headroom. It now
answers `None`, and the trial says the config names no root.
