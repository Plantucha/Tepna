---
bump: patch
type: added
brief: CAPTURE-DEVICE-CONTRACT-2026-12-24-BRIEF.md
---

**The capture-host has four new scripts for the probes P1 to P5 of the device study. The owner starts them.**

- `probe_find_time.py` (P1) measures how fast a worn sensor answers a scan.
- `probe_two_radios.py` (P3) tests two connects at one time on two radios.
- `probe_bluez_calls.py` (P2, P4 and P5) listens to the calls between the daemon and BlueZ. It changes no code of the daemon and needs no restart.
- `probe_box.py` holds the checks that P1 and P3 share. They refuse a run at night or while the daemon runs.

No script reads a signal, and the daemon imports none of them.
