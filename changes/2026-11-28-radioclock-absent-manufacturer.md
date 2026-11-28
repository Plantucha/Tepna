---
bump: patch
type: fixed
brief: none
---

Give the radio clock its own line when the controller reports no manufacturer.
A wedged radio read as "not Nordic" before, and the probe's own reason never reached the log.
