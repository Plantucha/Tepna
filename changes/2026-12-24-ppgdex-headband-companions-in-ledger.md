---
bump: patch
type: fixed
brief: none
---

The signal-quality table of PpgDex now says that it does not read the two companion files of a raw headband file. The recorder writes the gaps of the packet counter and the clock jumps beside each such file. PpgDex reads the headband file without them, and its table did not say so.
