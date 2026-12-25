---
bump: patch
type: fixed
brief: none
---

The Wi-Fi join of the monitor now works for a network whose name holds a letter outside ASCII, a quote or a backslash. The join refuses a name that it cannot write safely. If the monitor saved such a network before this version, type its password one more time. The old saved key could never join.
