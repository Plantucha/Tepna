---
bump: patch
type: fixed
brief: none
---

The capture daemon now uses a login reply of the ring that arrives late.

- **Before:** the daemon looked for the reply one time, 0.6 s after the request. A later reply changed nothing.
- **Now:** a late reply gets the same decision as a reply in time. A key reply ends the session, because the data behind it is ciphertext.
- **Data:** no packet behind such a reply goes into the night as SpO₂ or pulse.
