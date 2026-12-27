---
bump: patch
type: fixed
nodes: [ECGDex]
---

ECGDex: the Baevsky figures leave out the time across a hole.

- The variation range, the mode and its share now use the same intervals as the mean RR and SDNN.
- Before this change, a hole of 20 s in the ECG gave a variation range of 20 s. HRVDex then read a Stress Index near zero.
- The repair covers both exports and the Welltory row.
- The first beat has no interval before it. Its slot holds a copy, and that copy no longer counts. The share of the mode can thus change a little on a recording with no hole.
