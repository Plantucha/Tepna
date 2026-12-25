---
bump: patch
type: fixed
brief: none
---

- **`capture-host`: four ring tools take `--adapter`.** `ring_config.py`, `probe_rtc_read.py`, `probe_buzz_fiducial.py` and `probe_oxyii_ppg.py` used the default radio only.
- **`probe_ring_adv.py --summarize` reads a file that holds a torn row.** It counts that row in `unreadable_rows`. Before, it stopped with an error.
- **The pause between two runs is not an interval of the ring.** Each row names its run. The time under another label does not count either.
- **`tools/backfill_arrival.py` refuses a report path that goes through a link into the night.** Before, it wrote the report there.
