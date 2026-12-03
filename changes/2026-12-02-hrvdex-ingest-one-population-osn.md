---
bump: patch
type: fixed
---

HRVDex: an ECGDex import no longer joins the whole-record rMSSD to the epoch-median pNN50 in one row. The pNN50 is null there, and `pnn50Reason` gives the cause. A short record keeps its pNN50. Each row and each exported measurement now carries `analyzablePct`, the share of the record that the ECGDex artefact gate kept.
