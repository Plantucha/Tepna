---
bump: patch
type: fixed
---

**ECGDex: the QRS duration now covers the whole complex.** The old number read one lobe of the beat, about half of the true width.
The QT and the PR interval start from the same point, so they move too. A beat with no clear start or end of its QRS now gives
no interval, and the page and the export name the reason.
