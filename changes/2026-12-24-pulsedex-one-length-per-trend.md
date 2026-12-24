---
bump: minor
type: fixed
brief: none
---

The PulseDex cross-recording trend reads recordings of one length. SDNN grows with the record length, so short readings beside whole nights gave a false trend. The block uses the length class with more recordings, and the longer class on a tie. A recording with no length counts as a spot reading.

A generated recording leaves the trend when a real recording is present. The generator writes a source line above its rows, and the parser reads the mark from that line only. It does not read the file name.

The export names the class in `rowSelection`. Each metric counts the recordings that left, with the reason. The card note gives the same counts.
