---
bump: patch
type: fixed
---
Each host-axis publisher now states the anchors its axis lost (unit HA-1).

- ECGDex (ECG and ACC), PpgDex and MotionDex (both parsers) count the anchor candidates whose host or device stamp was absent. Each node drops such an anchor before `DexClock.hostAxis` sees it, so the spine count read 0.
- The three nodes forward the spine counts `nDeviceRepeats` and `nDeviceContradictions`.
- An export carries each count only when it is not 0, so a clean export keeps its bytes.
