---
bump: minor
type: added
---

**ECGDex keeps the curve of its frequency spectrum.** The app calculated the power at each frequency and kept only the totals of the bands. The result of an analysis now holds the curve too, in the field `spectrum`. A later change to the page can show it.

The curve gives the power density in ms² per Hz, from 0.003 Hz to 0.4 Hz. For one transform, the area under the curve is the total of VLF, LF and HF.

A long record shows the median of its scored five-minute windows at each frequency, with the quartiles. The area under that median curve is usually below the total power, so do not compare the two. A record with one window shows that window and no quartiles, because one window holds no spread.

The field also gives `nyquistHz`, the highest frequency that the beats can carry. For a slow heart it is below 0.4 Hz. Above it, a real peak and a false peak look the same.

A record with no bands has no curve. The field `bandsAbsentReason` gives the reason for both.

No band, peak or breath rate changes, and the export holds no curve.
