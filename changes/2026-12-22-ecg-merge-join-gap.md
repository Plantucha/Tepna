---
bump: patch
type: fixed
---
The night fold places each ECG recording of a night at its own start time. The join between two recordings counted the gaps inside the first one a second time, so every later beat was late by that dead time. A night with one recording, or with no gap in a recording before a join, does not change.
