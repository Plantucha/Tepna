---
bump: patch
type: fixed
brief: none
---
PPGDex: the device beat check pairs each marker with the true foot, and a record with no beat names the test that removed its beats.

- `alignDeviceBeats` pairs in two passes. The first pass gives the median lag. The second pass gives each marker to the free foot whose lag is nearest to that median.
- Before, a false foot 80 ms before the true one took the marker. On a made-up train with a lag of 192 ms the first window read 272 ms.
- The rule cannot repair a record with false feet on more than half of its beats.
- `analyze` names a fourth cause for a record with no beat. The gap test or the flat test removed each beat. The cause gives each count.
- Before, such a record gave the reason of an empty detection.
- The low-confidence reason of the HRV starts with the same cause.
