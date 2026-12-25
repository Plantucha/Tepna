---
bump: patch
type: fixed
nodes: [ECGDex, PpgDex]
---

A split companion file no longer replaces the recording it belongs to.

A long recording can arrive in parts, for example `…_ACC_part01of03.txt`. The page did not know the kind of such a name, so it read the file as a recording. When that file came first in the drop, the page set the true ECG file aside as a duplicate. Now each part has the kind of its whole file, and the parts of one file stay together in the correct order.

A file with an unknown name, for example `…_EVENTS.txt`, had the same effect. Now it never replaces the named ECG or PPG file of its session, in either order of the drop. The page lists it with the files that it did not use. An unknown name that is alone in its session is still read as a recording.

`dex-ingest.js` is part of ECGDex, PpgDex, OverDex and the Data Unifier, so all four pages are rebuilt.
