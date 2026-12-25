---
bump: patch
type: fixed
nodes: [CPAPDex, OxyDex]
brief: none
---

The fall-rate check of a desaturation now runs when there is no pulse.

A fall of SpO₂ that is too fast for blood is an artifact of the sensor. The check reads only SpO₂, but the code did not run it for a session with no pulse. The ODI of a CPAPDex session with no pulse can thus go down. OxyDex passes a pulse column for each night, so its page does not change.

The two pulse checks still give no verdict in such a session. When there is no measured SpO₂ pair, the fall rate is absent and not 0. The CPAPDex export then writes `selfGate: "fall-rate-only"`, not `ungated`.
