---
bump: patch
type: fixed
brief: RESIDUE.md
---
CPAPDex keeps three unmeasured values unknown (API sweep B5).
An EVE event on a session with no start anchor now has a null session offset, never the epoch in seconds.
A respiratory rate, tidal volume or minute ventilation lane with no finite mask-on cell now publishes null, and a reason names the lane.
A live-versus-card comparison with no scored fine lag now reports the lag as null with a reason, never 0 s.
