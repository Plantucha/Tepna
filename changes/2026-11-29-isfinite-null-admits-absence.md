---
bump: patch
type: fixed
brief: none
---

Read an unmeasured value as absence on eight surfaces, not as a measured 0.
`isFinite(null)` is true, because the global coerces its argument. A guard in
that form therefore admits the `null` a §∅-obedient DSP writes for a value it
did not measure.

PulseDex: the "vs prev" delta no longer equals the whole current value when the
earlier night measured nothing. The 7-night rMSSD and SDNN baselines now count
only the nights that measured one, and they name the count when it is short.

ECGDex and PpgDex: an unmeasured rMSSD gets no grade, so the card no longer
paints a red border under a value that printed an em dash.

DexProfile: the waist caption asks for a positive height before it divides by
one. A ground-truth check over an entry it cannot read now reports `unreadable`
instead of a divergence that it computed from NaN.

Integrator and OxyDex: the import boundary refuses a `t0Ms` that is not a
number. It no longer hands one to a comparator or to `new Date(str)`.

Analysis: `parseDerivedHr` skips a blank timestamp cell instead of storing it
at second 0.
