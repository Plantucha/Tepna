---
bump: patch
type: fixed
---

Two gate steps now tell a time cap from a real red (Tern #25883 §4). No user change.

`verify:hook-contract` gave exit 1 when its 10 s rig cap stopped a trial, and it counted the trial as a dead writer. A trial that stops with `RIG:ETIMEDOUT` now counts apart. If no other problem occurs, the step prints `⏱ UNEXAMINED` and exits 2. A hook that never ends gives the same result, so exit 2 is not a pass. Other rig codes, such as an absent `bash`, stay exit 1.

`verify:flag-drive` gave UNKNOWN when one child hit its cap, even when another tool failed. A real failure now wins and gives exit 1. The reason still names each child that hit the cap. A run whose only misses are cap hits stays UNKNOWN and exits 2.
