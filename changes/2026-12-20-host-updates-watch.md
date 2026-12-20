---
bump: minor
type: added
---

The unit watch now says when a host stops to take its package updates.

It reads four states on each host:

- the age of the package lists;
- the last automatic install;
- a package command that still runs after one day;
- an update that waits for a reboot.

A hung upgrade had held the package lock of the capture box for 7 days, and the daily update job still ended with success.
