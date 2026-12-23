---
bump: patch
type: fixed
---
Integrator: four fixes.

- An OxyDex export of one night keeps the clock fields that it declares. They are the RTC reset, the RTC offset, the timing source, the seam count and the reason. The fusion lost them, so a ring with a clock reset still took part in the clock comparison. An export of several nights states these fields as unknown, with a reason.
- A signal that did not record at the time of any periodic breathing episode does not corroborate the episode. An OxyDex episode counts for its full length, and not only for its start. The event of CPAPDex is a total for the night and gives no place. It thus excludes no signal.
- The drift rate of a CPAP clock segment is in ppm. It was 1000 times too small. The limit of 200 ppm was thus 200,000 ppm in effect. The fit now refuses each segment with a rate of more than 200 ppm, which it accepted before.
- The Integrator refuses a heart rate series with less than one sample in two minutes, and states the reason. Before, the page did not stop.
