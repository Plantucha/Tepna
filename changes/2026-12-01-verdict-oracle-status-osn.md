---
bump: patch
type: fixed
---

Three verdict tools now give a status that matches their counts.

`oracle-ecg-firmware-rr` no longer reports PASS when enough nights have a score but too few have a finite headline median. It reports UNDERPOWERED and names the finite count. `oracle-ppg-device-beats` reports UNKNOWN, not UNDERPOWERED, when the night floor is met and the pooled median has no finite value. `stuck-run-lengths` names the failing channel and its result in a FAIL reason, not the empty excluded tally `{}`.
