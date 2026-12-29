---
bump: patch
type: fixed
brief: none
---

This change repairs two small faults of the `capture-host`.

- **CPAP link:** noise with no start word in it no longer adds up in the receive buffer. The buffer holds one frame at most.
- **Night seal:** a read or write fault of the disk at the start gets a new try at each poll. A bad or lost key still stops the seal until a person acts.
