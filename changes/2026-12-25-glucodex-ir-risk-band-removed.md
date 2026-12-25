---
bump: major
type: removed
---

GlucoDex no longer has the IR-risk band.

- The band gave one of three words under the name of a disease. Its weights were a choice of GlucoDex, and no study holds them.
- The fusion card no longer shows the band and its gauge. The KPI and the table row are gone too.
- The summary export no longer has the field `fusion.irRisk`. This is why the bump is major.
- The event `glucose_autonomic_correlation` no longer has `irBand` and `irScore` in its `meta`. The keys `concordance`, `autoRisk` and `glyVar` stay.
- The registry no longer has the entry `irBand`, and the guide no longer has its card.
- The autonomic risk, the glycemic variability and the concordance do not change.
- The point of the fusion plot now has one fixed colour, because its colour came from the band.
- The export of a record with no ECG no longer names the band. Thus the GlucoDex export fixtures move.
