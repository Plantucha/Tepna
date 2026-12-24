---
bump: minor
type: added
---
The CPAP clock companion states the host zone of a night from before December 2026. Such a night has no zone name. Its companion read `host-zone-unstated`, and CPAPDex could not place the events on the host clock.

The companion now reads the UTC offset from the files of the night. The first source is the offset that each daemon start recorded. The second is a vote of the file times. Each arm needs a witness before the therapy and one after it.

A night is `clock-seam` when one file between the witnesses differs. It is also `clock-seam` when a clock log shows a zone change that the open files did not take. A night with one witness is `zone-one-end`. A night with no witness stays refused.

After the update the box writes each companion again. A night whose capture folder is gone from the box keeps the zone that its old companion stated. If the old companion stated none, the night stays refused on the box. A new command writes the companions of an archive into a new folder: `python3 cpap_clock_companion.py --cpap DIR --clock FILE --journal FILE --captures DIR --out NEW`. It prints the count of nights and the result of the control of the vote. `TEPNA_CAPTURE_TZ` no longer answers for a night with no zone name.
