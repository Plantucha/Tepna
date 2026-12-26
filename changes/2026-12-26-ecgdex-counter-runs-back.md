---
bump: patch
type: fixed
---

**ECGDex no longer moves samples in time when the device counter runs back.** The parser already refused such a counter and gave each sample its time from its index. But the host-clock correction still came from the refused counter. The made-up record is 420 s long, and its counter steps back 250 s at 240 s. There, samples landed up to 250 s from their true time. The export also gave a clock rate that no clock had.

The host axis is now refused in such a file, and its reason starts with `device-counter-not-monotone`. The sample rate, the drift profile and the export get no figure from that counter. The export gives `none` as the source of the time, so the Integrator does not use the record as a clock. A step back of 5 s had the same fault and has the same repair.

**Limits:** ECGDex does not name the step as a clock resync. Rows can be lost at the same place as the step back. The length of that hole is then not known, and the later samples are early by it.
