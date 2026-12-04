---
bump: minor
type: fixed
brief: none
---

GlucoDex reads the ECG night alignment as a real span intersection, and it scopes the nocturnal lows
to the ECG night before the hypo and QTc read.

The alignment verdict was a 59 h 55 min band. It passed a CGM window that ends twelve hours before
the ECG begins, so the page printed the green "Aligned night" panel over two records that share no
second. The verdict is now the intersection of the CGM window with the ECG span. A span needs an end,
so the page reads `recording.endEpochMs` first and the declared `durSec` second, and it states which
of the two it used. With neither, `nightOverlap` is null with the reason `ecg-span-unknown` — never
the false of a measured miss, and never the true of an alignment nobody measured. The panel has three
states, because the verdict has three.

The hypo and QTc reader got every night low of the whole record. A low 34 hours from the ECG raised
the same-night flag. The app scopes the episodes to the ECG span first and publishes the count the
scope dropped, with the episodes that carry no stamp counted apart. `hypoQtcRead` takes an optional
scope argument last, so a caller that passes nothing reads as before; the scope carries the reason,
because one refusal text explained every refusal and an ECG export with no duration read as "no
measured cadence".

The `hypo_qtc_arrhythmia_risk` impulse is a same-night claim. It shipped at confidence 0.95 beside
`nightOverlap: false` and carried no overlap field. The page now raises it only when the two spans
intersect, and its meta states the overlap, the minutes and the span basis.

The export gains `overlapMin`, `ecgSpan`, `alignmentReason`, `nocturnalHyposOutsideEcgNight`,
`nocturnalHyposUnstamped` and `hypoScope`. Every one is additive.

GlucoDex `manifestHash` 1f5630f95350 to 941401189692, and the compute closure 5604364c7c79 to
6268f6cceb8d. The five GlucoDex goldens regenerate unchanged, because no fixture input carries an
ECGDex export. The corpus-backed fixture is re-verified under the new closure. The suite gains 39
assertions: 38 in the GlucoDex app group and one source leg in the Clock Contract group.

Tern batch 134 F1, F2, F3.
