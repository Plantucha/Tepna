---
bump: patch
type: fixed
brief: none
---

Two tests of the USB reset scripts no longer fail by chance.

Each script ignores a stop signal until the line after its last write. The test sent one signal at the
instant of that write, so the signal could have no effect. The test now sends the signal again until the
script ends. The scripts did not change.
