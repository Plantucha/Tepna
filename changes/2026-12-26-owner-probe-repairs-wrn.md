---
bump: patch
type: fixed
brief: CAPTURE-DEVICE-CONTRACT-2026-12-24-BRIEF.md
---

**Three probe scripts for the owner now fit the box.** `probe_buzz_fiducial.py` has `--adapter hciN`, so the
buzz test can use the same radio as the daemon. Without the option it uses the BlueZ default, as before. The
example commands in `probe_find_time.py` and `probe_two_radios.py` now name the Verity as `Sense`. The old
name `Verity` fits no sensor when the box calls it `Polar Sense`, and then the script refuses to start. Both
examples now stop the daemon for 25 minutes, so it is back before the next pass of the watchdog.
