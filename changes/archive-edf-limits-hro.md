---
bump: patch
type: fixed
brief: none
---
The CPAP archive writer names a sidecar that it cannot read, and it goes on with the rest of the store. The file beside that sidecar stays, and the writer puts no other file over its time. When the samples are the same, the writer makes the sidecar again, so the fault ends by itself.

The writer puts the data on the disk before it gives the file its name. Before this change, a power cut could leave an empty file under the correct name.

The writer refuses a block that an EDF of this layout cannot hold. The cases are a sample interval that does not divide 4 s, a scale that the header cannot state, and a sample above 16 bits. It names the block and writes the rest. Before this change, one such block stopped the whole run or gave a file with a wrong scale.

The comparison of a card file with the archive exits with 2 when the file name has no known type. It exited with 0 and compared nothing.
