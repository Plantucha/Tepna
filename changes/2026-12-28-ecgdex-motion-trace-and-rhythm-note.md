---
bump: patch
type: fixed
---

**The motion trace of ECGDex shows a gap where the sensor gave no data.** The chart drew one straight line over such a stretch. The line now breaks there, and hatching with the label "no motion data" marks the stretch.

**The HRV values have a note when the AF screen reads Flag.** A Flag can be a false alarm. If the rhythm is irregular, a high rMSSD shows the rhythm and not recovery. The note stands in the banner at the top of the result. It does not appear for Clear or for Watch, and no number changes.

**Charts take long lists of values.** Some charts of the page could fail on a list of more than about 100,000 values. They now read the list one value at a time.
