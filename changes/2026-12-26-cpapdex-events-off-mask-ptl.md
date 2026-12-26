---
bump: minor
type: fixed
nodes: [CPAPDex]
brief: none
---

CPAPDex no longer gives a RERA index of 0 for a night on which the device counted RERA events.

- **RERA index:** the value 0 now needs the daily device value of that night to be 0. Before, one night above 0 on the card gave 0 to each night that had no RERA mark. A night with a device value above 0 now shows no index, with the reason `device-rera-above-zero`. A night with no device value has the reason `device-rera-absent`. The device value stays in its own field.
