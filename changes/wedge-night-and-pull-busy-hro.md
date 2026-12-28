---
bump: patch
type: fixed
brief: none
---

- **The CPAP row of one night lists the recoveries of that night only.** It listed each recovery that the box ever made. Each entry now also names what the daemon reset: Bluetooth or the radio.
- **The pull of the stored CPAP data waits while a live stream starts.** It waited only for a stream that ran. A start and a pull could thus go for the one link together.
