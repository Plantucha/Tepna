---
nodes: [ECGDex]
bump: patch
type: fixed
date: 2027-01-01
---

**ECGDex no longer calls the score of an event the signal quality.** No number changes.

- The score `conf` comes from a simple rule on the size of a heart-rate surge. For other events it is a fixed value.
- The Mean SQI tile and its table row now say that they show the mean score of all beats.
- The tooltip in the event list names the rule.
- The event list of an opened export now has a head row with the evidence mark for the score.
