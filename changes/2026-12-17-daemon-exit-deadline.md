---
bump: patch
type: fixed
brief: CAPTURE-HOST-RESOURCE-ORCHESTRATION-AUDIT-2026-09-05-BRIEF.md
---

A stuck task or a stuck worker thread no longer holds the capture daemon until systemd kills it. The daemon names what is stuck and exits within 15 s.
