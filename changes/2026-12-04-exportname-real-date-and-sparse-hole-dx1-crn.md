---
bump: patch
type: fixed
---
The shared export names and the sparse coverage block state only what they measured (unit DX-1).

- `exportName` reads a finite anchor outside the Date range as `undated`. It used to name the file `NaN-NaN-NaN`.
- A span under half a day keeps the window form as `lt1d`, not `0d`. A span of exactly 0 keeps the HHMM stamp, as the same-day contract pins.
- `coverageFromSegments` rounds a measured hole under 1 s up to 1 s. Whole-second rounding could publish a span equal to the recorded time.
