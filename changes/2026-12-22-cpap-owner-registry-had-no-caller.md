---
bump: patch
type: changed
brief: CPAP-ACQUISITION-HARDENING-AUDIT-2026-08-23-BRIEF.md
---

Remove the CPAP owner registry, which no code called. `as11_link_guard` is the one guard of the machine's link, and a new test shows that each raw sample sits in the record of one session.
