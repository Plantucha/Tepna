---
bump: patch
type: fixed
brief: none
---

ECGDex marks a wide extra beat (PVC) on its main wave.

- A wide PVC could have its mark on its second wave, up to 110 ms late. The app could then lose such a beat from its PVC count.
- The rule for such beats now reads the samples before the filter. It marks the lower wave only if the beat reaches further down than up.
- This repairs upright and inverted PVCs. On clean made-up ECG, usual beats keep their places.
- PAT Feasibility uses the same rule.
- Known limit: with a PVC at each second beat, some marks can still be wrong.
- Known limit: the app does not count a PVC that is not early, for example at the usual 0.80 s.
