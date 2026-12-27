---
bump: patch
type: fixed
brief: none
---
Three census tools accepted each unknown flag, because their call to the argument guard left out the arguments. This change repairs the three calls, and the guard now refuses a call that gives it no list. A new page shows the state of each tool on three of the tool requirements.
