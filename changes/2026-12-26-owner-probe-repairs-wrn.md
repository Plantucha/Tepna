---
bump: patch
type: fixed
brief: CAPTURE-DEVICE-CONTRACT-2026-12-24-BRIEF.md
---

**Two probe scripts for the owner now fit the box.** `probe_buzz_fiducial.py` has `--adapter hciN`, so the
buzz test can use the same radio as the daemon. Without the option it uses the BlueZ default, as before. The
example command in `probe_find_time.py` now names the Verity as `Sense`. The third script, `probe_two_radios.py`, had the same wrong example. The old name `Verity` fits no sensor
when the box calls it `Polar Sense`, and then the script refuses to start.
