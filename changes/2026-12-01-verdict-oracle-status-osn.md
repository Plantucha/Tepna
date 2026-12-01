---
bump: patch
type: fixed
---

Three verdict tools now give a status that matches their counts.

`oracle-ecg-firmware-rr` no longer reports PASS when enough nights were scored but too few carry a finite headline median: it reports UNDERPOWERED and names the finite count. `oracle-ppg-device-beats` reports UNKNOWN, not UNDERPOWERED, when the night floor is met and the pooled median cannot be computed. `stuck-run-lengths` names the failing channel and its reading in a FAIL reason, not the empty excluded tally `{}`.
