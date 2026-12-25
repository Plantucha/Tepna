---
bump: patch
type: fixed
brief: none
---
`vigil.sh` with `VIGIL_HOST` now starts the daemon with the new option `--web-host`, on the one real
config. Before, each call wrote a changed copy of the config to a temporary folder. The daemon then looked
for the CPAP pairing file beside that copy, and the monitor page saved its settings into it.

The CPAP live helpers refuse a time that is not a finite number. Before, such a value passed each
comparison: a card read could start with no wait, and a harvest marker could stop the catch-up at boot.
A harvest marker in the future now covers nothing, and the log line says so.

A row of the session journal counts as a reached poll only when its cell says so. The four readers of
that cell now use one function.
