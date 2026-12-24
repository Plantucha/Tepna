---
bump: patch
type: fixed
brief: none
---

This change repairs six small faults of the live CPAP stream.

- **The auto-stop** has a default flow limit of 0.1 L/s. The old default of 0.5 L/s is above the peak of a calm breath. It ended the stream after 2 minutes of quiet sleep. A box that sets its own limit does not change.
- **The hold of the auto-stop** adds the time of each sample. A change of rate does not make it shorter.
- **One sample that is not a number** no longer ends the stream. The live view leaves that batch out, and the session line counts it as `view_errors`.
- **A stream that ends by itself** removes its two live cards. An error at its end has a line in the log.
- **A stop that something interrupts** still closes the link to the machine.
