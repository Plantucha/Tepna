---
bump: patch
type: fixed
brief: none
---
`tools/auto-rescue.sh` exits 2 when it cannot read the status, stage, write the tree, make the commit or write the ref. Before, each of these runs exited 0, and a failed ref also printed "snapshotted".
