---
bump: patch
type: fixed
brief: none
---

`verify-fixtures` writes no stamp after a suite that died, that printed no summary, or that counted more failures than the one it excuses. `verify-draft-kills` counts a kill only when both runs gave a value and the real code gives the recorded one. `verify-drafts` counts a block that it cannot parse. `witness-baseline` names an unreadable state file, prints the age of the state, and exits 2 when a part of it is missing.
