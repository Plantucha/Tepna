---
bump: patch
type: fixed
brief: none
---
`tepna-sysfiles.sh` reports success only when the check compared at least one file. Before, an empty check script exited 0, and the helper reported success. An exit code of the check itself does not change.
