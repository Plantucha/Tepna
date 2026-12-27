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

**The four probe scripts now refuse what they cannot use, before they touch a radio.** An unknown or shortened
option, a value out of range, an absent output folder and an existing output file each end the run with exit
code 2. `--replace` lets a run write over an old file. `probe_buzz_fiducial.py` now needs `--out`.

Each script
names its input, and its exit code follows its result: 0 pass, 1 fail, 2 could not look. A bus record with no
message, an empty journal and a record with no call are no longer a normal end. `--selftest` runs the rules of
each script on made-up input and prints the count of its checks.

They also refuse an output that they cannot write, a status file of the wrong shape, two names for one sensor
and a time limit below one second. The pleth file leaves the sensor time blank; it wrote 0 before.
