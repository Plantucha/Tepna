---
bump: patch
type: fixed
brief: none
---

Read the OxyDex and CPAPDex kinetics gate over two seconds. A whole-percent glide of 1.5 %/s or less no longer reads as a cliff. The limit stays 1.5 %/s. A clean 4 % fall in one or two seconds is still an artifact. The CPAPDex mirror now also skips a pair with an absent end.
