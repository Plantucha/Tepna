---
bump: minor
type: added
nodes: [Integrator, OverDex]
brief: INTEGRATOR-COMPARATORS-2026-10-18-BRIEF.md
---

The Integrator now compares the heart rates of the devices to find a wrong clock. Before, only the events proposed a shift, and most clock errors gave no proposal and no warning.

The page names the device whose clock can be wrong when each other device agrees on it. With two devices, it names both. The app moves nothing on this finding.
