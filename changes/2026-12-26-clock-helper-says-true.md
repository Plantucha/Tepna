---
bump: patch
type: fixed
brief: VIGIL-GPS-STRATUM1-2026-10-10-BRIEF.md
---

**The clock page of the capture box now says "ok" only when chrony uses the NTP servers.**

- The helper names each server that chrony does not have, and each server that a different file sets already. Before, it said "ok" for both.
- The deploy script wrote the server into `chrony.conf`, where the monitor could not change it. It now uses the helper, and it names an old line without a change to it.
- A resync says that the log threshold was not written when the write failed. The resync itself goes on.
- The installer asks `sudo` about the grant and starts no helper. Before, it said "no" for a grant that works.
- The helper refuses a poll time of more than six digits. Such a number gave the fastest poll. It also refuses a first digit of 0.
- Git ignores the temporary file of a config write. A leftover one would stop the updates of the box.
