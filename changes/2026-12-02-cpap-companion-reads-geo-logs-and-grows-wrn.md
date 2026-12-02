---
bump: patch
type: fixed
brief: none
---

The CPAP clock companion reads a host clock log that starts with comment lines. It also rewrites a companion when its night folder grows.

- CC1 (Tern batch 33): `host_sync` read the header from line 0. On a box with geo on, the writer puts `# elevation_m=` there first. The companion then said `no-host-clock-rows` for every night. Now it skips the leading `#` lines, as nightqc does.
- CC2 (Tern batch 33): a harvest that copied part of a night wrote a companion with a short window. No later run revised it. Now `write_companions` writes a new one when the folder holds more stamped EDFs than the companion counts. It leaves alone a companion that it cannot read.
