---
bump: patch
type: fixed
brief: none
---

**The CPAP stream watchdog, the air audit and the seal anchor say what they did not examine.**

- A machine that is off in the day no longer hides a night whose live stream never started. The therapy minutes are then a lower limit, and the watchdog refuses only the two "ok" answers.
- An EDF file that nobody could read no longer gives "the stream died early". The state is then "unknown", and the text gives the number of those files.
- The nightly air audit fails when the config names no device, because it cannot find a foreign connect.
- The sniffer report no longer counts a scanner as an advertiser.
- A proof with only unknown attestations no longer reads as a proof with none. The reason gives their number.
