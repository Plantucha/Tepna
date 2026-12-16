---
bump: patch
type: fixed
brief: RESIDUE.md
---
capture-host publishes a worn verdict for the Muse S Athena headband (board #16229, #16266).
Two independent sensors vote: the four EEG electrodes and the light level on the four optical channels.
Each sensor says not worn only after 12 blocks of 10 s in a row.
A slip of one or two electrodes gives no removal.
A sensor that cannot decide names its reason in `worn_why`, and the verdict is then absent, never worn.
