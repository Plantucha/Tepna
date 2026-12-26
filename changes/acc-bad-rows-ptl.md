---
bump: patch
type: fixed
nodes: [PpgDex, MotionDex]
---

The motion gap file: a row that cannot be read is now counted, and the page shows the count.

- PpgDex counts each such row, and the signal quality table gives the count. A file with no readable row, or with no bytes, shows as not read, with the reason.
- The respiratory-rate page gives the count beside the night. MotionDex now counts these rows for it.
- MotionDex: a row with an empty duration is not a gap of 0 ms. It counts as a row that cannot be read.
- MotionDex: when no row of the file can be read, the number of blanked epochs is absent, with the reason. It was 0 before.
- MotionDex: the export and the page give the number of rows that cannot be read beside the number of blanked epochs, which is then a minimum.
- The respiratory-rate page names a companion file with no bytes. It said nothing before.
- MotionDex: when the activity analysis refuses a night, the export gives no number of blanked epochs, and the reason of the refusal. It was 0 before. The other epoch counts of that night are then null, and the export does not drop their keys.
- MotionDex: when no row of the gap file can be read, the page note says that there is no count of blanked epochs.
