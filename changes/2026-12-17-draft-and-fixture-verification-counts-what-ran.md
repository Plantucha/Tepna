---
bump: patch
type: fixed
brief: none
---

`verify-fixtures` writes no stamp after a suite that died, that printed no summary, or that counted more failures than the one it excuses. `verify-draft-kills` counts a kill only when both runs gave a value and the real code gives the recorded one. `verify-drafts` counts a block that it cannot parse. `witness-baseline` names an unreadable state file, prints the age of the state, and exits 2 when it read only a part. It left the flag census, because its file read now sits in a function, so `flag-exit-drive` drops its recipe.
