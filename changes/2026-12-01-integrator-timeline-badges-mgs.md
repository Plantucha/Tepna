---
bump: patch
type: changed
---

The Integrator timeline now carries an evidence disc on each series it draws.

`renderTimeline` emitted no badge, while the other 20 metric surfaces in `integrator-render.js` carried
one (Shrike item 41, GAP-1). Each legend entry now leads with a disc: `measured` for each node's tick lane
and for the overlap window, and the `confirmed_apnea` grade for the red apnea markers. A test counts the
three discs and fails on a bare legend entry.
