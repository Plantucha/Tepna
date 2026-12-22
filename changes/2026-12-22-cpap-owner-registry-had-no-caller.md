---
bump: minor
type: added
brief: CPAP-ACQUISITION-HARDENING-AUDIT-2026-08-23-BRIEF.md
---

The box now records the states of each live CPAP session in `SESSIONDETECT.lifecycle.csv`, so a stop and a failure read differently the next morning. It no longer holds the CPAP owner registry, which no code called: `as11_link_guard` is the one guard of the machine's link.
