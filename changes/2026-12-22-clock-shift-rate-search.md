---
bump: minor
type: added
nodes: [Integrator, OverDex]
brief: INTEGRATOR-COMPARATORS-2026-10-18-BRIEF.md
---

The Integrator now compares the heart rates of the devices to find a wrong clock. Before, only the events proposed a shift, and most clock errors gave no proposal and no warning.

The page names the device and the file whose clock can be wrong in two cases. In the first, each other device agrees on it. In the second, a device with a measured clock disagrees with it. With two devices and no measured clock, it names both. When two or more devices agree with each other and disagree with a measured clock, it names all of them and no culprit. The app moves nothing on this finding.

Two heart rates need 4 hours in common. We chose this limit from a made-up model, after the one run of the search on recorded nights. A pair with less gets no answer, and the export says `overlap-too-short-to-search`.

The search reads the heart rate only, so it does not test a CPAP that has no heart rate.
