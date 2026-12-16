---
bump: patch
type: fixed
brief: none
---

- OxyDex: `desSev` divides by the measured SpO2 seconds, as `pred3p` does. A dropout no longer dilutes it (Shrike 1709 A2).
- OxyDex: a night with no SpO2 reading gives `desSev` null with reason `no-measured-spo2-second` (Shrike 1709 A1).
- OxyDex: `hrDecelRuns` reads null when the pulse column holds no reading. The CSV prints an empty field there.
- PAT Feasibility: the detail worker states a load failure on the focus card (Shrike 1647 A1).
