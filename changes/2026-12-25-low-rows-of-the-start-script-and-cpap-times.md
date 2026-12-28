---
bump: patch
type: fixed
brief: none
---
`vigil.sh` keeps one private run-time copy of the config when `VIGIL_HOST` is set. Only a start writes
the copy, and `stop` removes it. Before, each call left one more copy in the temporary folder.

The CPAP live helpers refuse a time that is not a finite number. Before, such a value passed each
comparison: a card read could start with no wait, and a harvest marker could stop the catch-up at boot.
A harvest marker in the future now covers nothing, and the log line says so.

A row of the session journal counts as a reached poll only when its cell says so. The four readers of
that cell now use one function.
