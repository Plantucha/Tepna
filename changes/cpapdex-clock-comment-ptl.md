---
bump: patch
type: fixed
brief: none
---
CPAPDex: a comment in the export code said that the stamps are on the host axis after a measured clock. The stamps stay on the device clock, and the consumer adds `shiftMs` one time. No output changes.
