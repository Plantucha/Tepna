---
bump: patch
type: fixed
---

**The treatment-response page ends each run correctly, and it shows only the result of that run.** An error in a run kept the lock, the heartbeat and the disabled Run button. Each run now ends through one function, and an error clears the result and names itself in the status line. A run with no scored patient, and a failed worker boot, left the result of the run before it on the page. Each now clears the cards, the table, the figures and the downloads.

The result has three new fields, `cancelled`, `total` and `finished`, which say how the run ended. A reload with a saved run that fails the resume test starts no new run. The resume test now also needs the flat-arm array. A pool with no ready worker gets a new boot, and that boot stops the old workers.
