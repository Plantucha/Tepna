---
bump: patch
type: fixed
brief: none
---

- NSRR adapter: `findSignal` tries an exact match of the normalised label first, then the substring match.
- The MESA files store `Pres` before `HR`. The reader took the pressure as the pulse, and now takes `HR`.
