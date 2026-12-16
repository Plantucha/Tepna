---
bump: patch
type: fixed
brief: none
---

The NSRR `findSignal` fallback now walks the label names in their order of trust, and a name of two
characters or fewer matches a whole token of the channel label only. So a `Pres` or `Pressure`
channel never reads as the pulse, and `SpO2 BB` wins over an earlier `Sat Status` (Shrike 2633).
