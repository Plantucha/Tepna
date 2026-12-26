---
bump: minor
type: fixed
nodes: [CPAPDex]
brief: none
---

CPAPDex no longer gives a RERA index of 0 for a night on which the device counted RERA events.

- **RERA index:** the value 0 now needs the daily device value of that night to be 0. Before, one night above 0 on the card gave 0 to each night that had no RERA mark. A night with a device value above 0 now shows no index, with the reason `device-rera-above-zero`. A night with no device value has the reason `device-rera-absent`. The device value stays in its own field.
- **Breath rate:** the rate now divides the breaths by the time that the flow signal and the mask share. Before, a flow signal of half the night gave half the rate. The tile states the covered minutes when they are fewer than the mask-on minutes.
- **Last mask-on sample:** an event in the last sample period of a mask-on run now counts as an event on the mask.
