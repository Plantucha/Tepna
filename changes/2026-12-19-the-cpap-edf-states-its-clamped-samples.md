---
bump: patch
type: fixed
---

The live CPAP recorder now counts each sample that lies outside the range of the EDF file. The log states the count, and a `_CLAMP.txt` file beside the recording gives it per channel. A session with no such sample writes no extra file. The night report adds up those files and prints the total.
