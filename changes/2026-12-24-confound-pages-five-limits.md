---
bump: patch
type: fixed
---

**The two confound pages keep a night with no AHI out of the AHI numbers, and they say so.** On the HRV confound page a night with no ground-truth AHI was a night with an AHI of 0. It is now out of the model, the healthy reference, the ROC and the figures, and the page and the result count it (`ahiAbsentN`). On the CGM and HRV coupling page one such night stopped the two pooled AHI legs for all patients. The AHI legs and the partial r now use the nights with an AHI, and the result gives `ahiNightsExcluded` with its reason.

The HRV confound page compared the raw AUC of all nights with the adjusted AUC of the nights with an age. The tile and the figure now compare the two AUCs on the same nights. The result keeps `aucRaw` and adds `aucRawAged`.

The CSV of the HRV confound page has a new last column, `patient`. The result of each page has three new fields, `cancelled`, `total` and `finished`, which say how the run ended.
