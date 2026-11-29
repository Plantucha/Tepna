---
bump: patch
type: fixed
brief: none
---

Publish an absence as null in five confirmed DSP paths, never as an in-band 0.

OxyDex: a whitespace-only offset column gave `offsetS: 0`, a measured zero RTC offset.
The cross-night engine returned 0 for an undefined weighted SD.
That 0 then floored the personal baseline and produced a 20 sigma clamp.
Eight cross modules carry the same engine, so all eight carry the fix.

ECGDex: a null device stamp became the alignment origin. It placed every
unstamped row on the recording's first second.
Integrator: the global `isFinite` admitted `''`, `true`, `[]` and `'1234'` as a
segment bound. A string `startMs` then concatenated into a bound built from text.

PpgDex: one absent sample poisoned the running mean for the whole tail.
A window that holds an absence now refuses, and every later window recovers.
