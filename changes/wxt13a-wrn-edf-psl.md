---
bump: patch
type: fixed
brief: none
---

The CPAP stream-minutes reader and the clock companion refuse an EDF whose body is shorter than its header count. The stream-minutes reader skips the writer's temporary file. A failed BRP rewrite removes its temporary file and tries again on the next batch. `rec_to_psl` puts the start stamp in its default file name, and its report says that the host column holds the device clock.
