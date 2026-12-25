---
bump: patch
type: fixed
brief: none
---

The night archive now goes on after a bad night. Before, one night that failed stopped all later nights and the `stored/` and `cpap/` trees. The round now ends only when the link or the disk goes away. The status names each night that did not go, and the monitor shows the names.

A file that changes during an rsync push now keeps its night open, so the night goes again.

The marker of a night now names the target. After a change of the rsync target, the nights go to the new one. An old marker with no name counts for the target of today, so an update does not send all nights again.

These points are for a mounted mirror:

- A file that changes and keeps its size now reaches the mirror. The check before a deletion uses the same rule.
- A new backup disk gets the old nights again, but only when it is a disk of its own. An unmounted disk thus cannot fill the disk below it.
- A copy that breaks leaves the good copy in place.
- The status says when the mount does not keep the time of a file.
