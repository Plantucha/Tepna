---
bump: minor
type: fixed
nodes: [CPAPDex]
brief: none
---

CPAPDex no longer gives a RERA index of 0 for a night on which the device counted RERA events.

- **RERA index:** the value 0 now needs the daily device value of that night to be 0. Before, one night above 0 on the card gave 0 to each night that had no RERA mark. A night with a device value above 0 now shows no index, with the reason `device-rera-above-zero`. A night with no device value has the reason `device-rera-absent`. The device value stays in its own field.
- **Breath rate:** the rate now divides the breaths by the time that the flow signal and the mask share. Before, a flow signal of half the night gave half the rate. The tile states the covered minutes when they are fewer than the mask-on minutes.
- **Last mask-on sample:** the last sample period of a mask-on run now counts as time on the mask. An event in it is thus an event on the mask.
- **Events off the mask:** the device can score an event with the mask off. Such an event no longer removes the AHI and its three parts. The minutes on the mask had a scorer, so 0 is a measurement there. Each place that shows the AHI now states the count of these events. It counts a RERA apart from an apnea or hypopnea. The CSV has two new columns after the AHI, and the export has two new fields. This replaces the earlier rule, batch 191 S3. That rule gave no index and the reason `events-outside-mask-on`.
- **Usage trend:** the slope now counts by therapy night, from noon to noon. Before, it counted by date. A mask put on after midnight moved that night by one day. The refusal `one-calendar-day` is now `one-calendar-night`. The tile states its span in calendar nights.
- **"New" button:** it now also removes the last status message.
- **RERA tile:** a dash now states its cause. The three reasons `rera-capability-unwitnessed`, `device-rera-absent` and `device-rera-above-zero` each have a sentence.
- **Usage tile:** the recorded hours below the usage value now carry their own badge. Before, they stood under the badge of the usage hours. A night with no recorded hours shows no text there.
- **Full metrics table:** the recorded hours have their own row and badge, and the usage note no longer holds them. The RERA row gives the same sentence as the tile when it has no index.
