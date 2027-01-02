---
bump: patch
type: fixed
date: 2027-01-02
---

fix(capture-host): "Save alerts" of the monitor is off until the stored state of the alerts is there

The tick box "Send alerts" is empty until the box answers. A save always sends that tick box, so a save
before the answer, or after a failed read, switched the alerts off. The button is now off until the state
arrives. After a failed read, the card says so. An answer with no state no longer reads as "no destination
set".
