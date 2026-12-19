---
bump: minor
type: changed
brief: none
---

**ECGDex has a new rule for the AF screen, and its grade goes from experimental to emerging.** The screen takes out each beat interval beside a beat typed PAC or PVC. It then reads the variation of RR and the entropy of ΔRR as a mean over five neighbour windows. The mean never reaches across a dropout. A pre-statement fixed the gates before the test, and the frozen rule met them in one blind read. The test set is a public ECG set with rhythm annotations.

Two limits stand on the card, in the guide and in the export. The test set held almost no record without fibrillation, so the false-alarm rate on healthy people is not measured. The screen finds records with much fibrillation, and it does not name most records with little. A clear screen does not exclude AF.

A beat with no type no longer counts as ectopy. Before, beats with no type could hold the screen at a clear result.

The export has one new field, `windowsNoFeature`. It counts the windows with usable beats that gave no feature. If no window gives a feature, the verdict is `insufficient`.
