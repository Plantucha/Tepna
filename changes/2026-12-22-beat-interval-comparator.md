---
bump: minor
type: added
nodes: [Integrator, ECGDex]
brief: INTEGRATOR-COMPARATORS-2026-10-18-BRIEF.md
---

The Integrator compares the beat intervals that ECGDex computes with the ones that the strap firmware wrote. A table shows the typical difference, the worst 5-minute window and the differences of the night. A graph shows the difference over the night.

ECGDex exports the comparison for each 5-minute window. A window with too few matched intervals has no value, and it says why. A window that ECGDex refused stays in the count with its reason. The grade of the difference is experimental, because each minute uses the match with the smallest difference. A night with no firmware file says so.
