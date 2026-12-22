---
bump: patch
type: fixed
---
Integrator: four fixes. An OxyDex export of one night keeps the clock fields that it declares (RTC reset, RTC offset, timing source, seam count and reason). Before this fix the fusion dropped them, so a ring that had declared a clock reset still took part in the clock comparison. An export of several nights states these fields as unknown, with a reason. A signal that did not record at the time of any periodic breathing episode does not corroborate the episode. The published drift rate of a CPAP clock segment is in ppm; it was 1000 times too small. A heart rate series with less than one sample in two minutes is refused with a reason; before, the page did not stop.
