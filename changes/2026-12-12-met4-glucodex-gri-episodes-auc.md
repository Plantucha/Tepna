---
bump: minor
type: added
brief: RESIDUE.md
---

### GlucoDex publishes the Glycemia Risk Index, whole-record glucose episodes and the area beyond 70 and 180 mg/dL

GlucoDex now computes three more figures on every record. Both export roads carry them through one
projection, so the bus document and the summary cannot disagree.

- **GRI.** The code uses the Glycemia Risk Index of Klonoff et al. 2023 (J Diabetes Sci Technol,
  doi:10.1177/19322968221085273), Equations 1 to 4. The index is 3.0·VLow + 2.4·Low + 1.6·VHigh +
  0.8·High, with a cap at 100. Its four bands are the existing time-below and time-above bands, so
  the index reads their raw counts. A censored Low or High cell already sits in its band. The
  index therefore stays exact when the sensor saturates. The export also carries the hypo and hyper
  components, as the paper asks.
- **Episodes.** The code counts four kinds over the whole record: below 70, below 54, above 180
  and above 250 mg/dL. A run of 15 min or more starts an episode, and 15 min at 70 mg/dL or more
  ends a hypo episode (Danne et al. 2017, Diabetes Care, doi:10.2337/dc17-1600). That paper gives
  no end rule for a hyper episode. The code uses the mirror of the hypo rule, and `episodeEndRule`
  states it. A warm-up, long gap or compression cell closes an open episode as `gap`.
- **Area.** The area below 70 and above 180 mg/dL is in mg/dL·h per 24 h of measured time. A Low or
  High cell has no value, so the sum skips it, and a flag marks the area as a floor. Under one
  measured hour, the area is null with the reason `under-1-measured-hour`.

A figure that cannot compute is null, and `absentReasons` names the condition. Nine registry rows
grade the figures. The GRI and its components are `validated` with the cited paper. The counts and
areas are `measured`. The citation ledger gains both DOIs, and Crossref confirms each one.

The new test group goes from red to green. Against the DSP before this change, 29 of its 31 legs
fail. A hand plant that ends an episode after one recovered cell turns the 15-min recovery leg red.
The five GlucoDex goldens moved, and `tools/regen-glucodex-goldens.mjs` regenerated them by
re-running the real modules.
