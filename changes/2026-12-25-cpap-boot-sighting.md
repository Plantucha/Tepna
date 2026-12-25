---
type: fixed
bump: patch
---

**capture-host:** after a restart, the CPAP auto-start waits for one live Therapy reading. Before, a Therapy row in the
journal that was up to 24 hours old could start the stream, although no session was running. A true night still starts,
at the first reading of the detector.
