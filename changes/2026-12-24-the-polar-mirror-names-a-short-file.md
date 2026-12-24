---
bump: patch
type: fixed
brief: none
---

`polar_mirror.py --redact` now refuses a folder where an earlier run left a personal file in full. It names each file, reads nothing from the device and changes nothing. Before, it kept those files and reported them as "already local".

A file that arrives short is now a failure. The tool names it, says "Do not wipe the device", and does not end with exit code 0. The same exit code applies when a folder of the device did not list.

A file name of the device can no longer write outside the mirror folder.

`archive.include_subtrees` now reads `incoming/` and `./incoming` as `incoming`, and refuses them. Before, an rsync target got the partial downloads. It also refuses an entry outside `captures/`, and `captures/` itself. The log names each entry that the archive does not copy.
