---
bump: patch
type: fixed
brief: none
---

GlucoDex: the night glucose CV of the ECG fusion reads the glucose of that ECG night.

- Before, it took 00:00 to 06:00 of every night in the record. The event then carried the start time of one night.
- Under 3 h of measured glucose during the ECG there is no value and no `nocturnal_glucose_risk` event. The
  export and the page give the reason. The 3 h floor is a choice, and no study supports it.
- The export, the event and the page give the measured minutes. The event names the scope of both halves:
  `nightCV` covers the ECG night, and `glyVar` covers the whole record.
