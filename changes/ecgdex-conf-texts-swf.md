---
bump: patch
type: fixed
brief: none
---

Four ECGDex texts said that event confidence comes from the signal quality. It does not. Each event takes a fixed prior, or a rule on the surge amplitude, and the SQI goes beside it as `sqi`. No number changes.

- The note of the Signal Quality section says that the per-beat SQI goes beside each event.
- The Mean SQI tile and its row in the metrics table say the same.
- The tooltip of the `conf` cell in the event list read "signal quality". It names an event likelihood.

Two comments in `ecgdex-dsp.js` had the same claim, and they change too.
