---
bump: patch
type: fixed
brief: O2RING-HOURLY-HR-ARTIFACT-2026-08-02-BRIEF.md
---
**OxyDex no longer lists a doubled O2Ring pulse rate as a heart-rate spike.**

The ring sometimes counts each beat twice for some seconds. The fault returned on 2026-08-06 and ran
to 2026-08-29, most often at 01:00, 02:00, 03:00 and 04:00. Its ramp is slower than the limits of both
existing filters. `nullDoubledPulse` finds it by shape: a still finger, a rise of 8 BPM or more in one
second, a peak of 1.5 to 2.3 times the rate before it, and a return to that rate. Those samples become
null, and `stats.artifactHrDoubled` counts them.

Measured on 156 nights, main against this change:

- In the August period, the spikes fall from 81 to 36. Those near a clock hour fall from 55 to 12.
- In the affected five-minute epochs with an ECG, the mean error falls from 2.09 to 0.46 BPM (52 epochs).
- The cost is 10 removed spikes away from a clock hour. The ECG shows that at least one of them was real.

The export names each withheld span in `timeseries.hr.withheld`, with the reason `pulse-doubled`.
