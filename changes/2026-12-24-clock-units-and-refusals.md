---
bump: patch
type: fixed
brief: none
---

The clock record of a host with systemd-timesyncd now converts the root dispersion and the jitter by their units. The unit comes from the size of the value. Thus 213 µs read as 213 ms, and 2.5 s read as 2.5 ms.

The source is systemd v255. The file `src/timedate/timedatectl.c` prints both values with `format_timespan` from `src/basic/time-util.c`. Clock files that exist do not change.

An IPv6 time server now has its address in the clock record. The clock page now refuses a line with one bad time server and names that entry. Before, it set the other servers and showed a check mark.

The jitter-floor command now names a refused time zone, an absent folder and a folder without arrival files.
