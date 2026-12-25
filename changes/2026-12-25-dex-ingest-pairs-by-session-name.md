---
bump: minor
type: fixed
nodes: [PpgDex, ECGDex]
---

PpgDex no longer gives the files of one device to the recording of a different device.

The name of an O2Ring file has no device number that the planner reads. When you dropped a ring recording and an arm recording together, the ring took the arm sensor's motion, beat and coverage files. The motion of the arm then rejected beats of the finger, and the coverage of the finger was too low. The arm sensor could also take the ring's coverage file.

Now a file with no device number pairs only with the recording that has the same name before the suffix. Two files with plain names still pair, because their names do not say where they came from. A marker file from the phone still goes to each recording of the drop.

When no recording of the drop can take a file, the result line now names that file. Before, the page did not say that it left the file out.

`dex-ingest.js` is part of ECGDex, PpgDex, OverDex and the Data Unifier, so all four pages are rebuilt.
