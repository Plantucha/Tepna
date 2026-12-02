---
bump: patch
type: fixed
brief: none
---

Four mutation gaps in `cpap_detect.py` read no test (Tern batch 28, rows CD-1a, CD-1b, CD-2a and CD-2b, board #11098).

The two range guards in `parse_use_marker` refuse 13, 40, 25 and 99. Every loosened bound refuses those too, so no assertion observed the bound itself. Four tests now read the accepted value AT each bound and the refused value one step outside it. They accept month 1 and 12, day 1 and 31, 00:00:00 and 23:59:59. They refuse month 0, day 0, day 32, hour 24, minute 60 and second 60. The expected markers are literals, because a `calendar.timegm` call in the test would recompute the implementation.

`build_observation` had one reader of a partial read, so dropping any other keyword of the full read changed nothing. One test now gives each of the five fields its own value and asserts all five.

`host_ms = int(self._mono() * 1000)` had no reader at all: every poll test asserts the decision and never the stamp. One test reads two journal rows and pins both the scale and the second clock read.

Twenty-eight hand plants cover the four sites. Twenty-seven read red by assertion name against the new tests alone. The twenty-eighth, `month <= 13`, dies on the pre-existing out-of-range test.
