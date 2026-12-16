---
bump: patch
type: fixed
brief: none
---

`nightcheck.py` names a journal, config or watchdog log that it could not read. Each check that needs that input reports NOT_RUN with the reason, not a PASS over an empty input.
