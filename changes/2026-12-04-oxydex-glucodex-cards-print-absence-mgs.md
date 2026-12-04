---
bump: patch
type: fixed
---

The OxyDex and GlucoDex cards print an absent value as absence (Tern batches 125, 141 and 146).

OxyDex: a spike imported with no detail no longer prints `null → null bpm · +0` or a `+0` badge. A refused duration prints a dash and "not measured", not `null min`. The readiness hero names the stability score when no readiness block answered.

GlucoDex: the line chart breaks its stroke at a hole. The histogram skips an absent reading. The risk gauge draws nothing for a null score. The AGP card draws a half-hour column only over 10 or more readings, and the header counts only those columns.

Render files only, so `computeHash` does not move.
