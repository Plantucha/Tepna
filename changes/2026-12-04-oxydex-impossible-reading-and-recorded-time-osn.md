---
bump: patch
type: fixed
brief: none
---

# OxyDex treats an impossible reading as absent, names the recorded time of a night with a hole, and exports the struck count

A night that arrives as rows, and not as a CSV file, kept every finite number. One row with an SpO2
of 0 gave a minimum of 0 %, raised a critical-dip flag and led the page with "nadir SpO₂ 0%". The
CSV parser already refuses that cell as out of range.

`processNight` now reads an SpO2 outside 50 to 100 % as an absent reading, before any consumer.
The stats pass holds the same range for SpO2 and holds 20 to 250 bpm for the heart rate. The night
counts what it refused in `stats.spo2OutOfRange` and `stats.hrOutOfRange`. A night with no such
reading gains no key.

An 8 h night with a 3 h hole printed `Sleep 8h00m` and graded it as a full night. The night now
carries `stats.recordedMin` beside `stats.durationMin` when it has a coverage block. The readiness
tile grades the recorded time. The readiness tile, the clinical summary, the night header and the
Duration tile name the recorded time. A contiguous night does not change.

`stats.clockNonMonotonic` is now true only for a span that runs backwards. An inflated span on a
clock that runs forward keeps `durationInflated`, and its coverage reads `sparse`, not
`discontinuous`.

The perfusion self-gate strikes a desaturation that is a probe artifact, and ODI-4 counts the
rest. The export wrote the rate and the count only, so a reader did not see how many the gate
struck. The exported `odi4` object now carries `artifactExcluded` when the gate struck one or
more. The clinical ODI tile and the night-detail ODI tile print the struck count beside the
events. The ODI-4 trend legend names each night that has a struck count. A night with none struck
gains no key and no text.

Tern batch 178, unit OX-6 (S1 partial case, S2 and S3).
