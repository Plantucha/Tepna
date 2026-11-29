---
bump: patch
type: changed
brief: none
---

Bind the HRV age-confound paper's reproducible numbers to a fresh paper-scale measurement.
`papers/hrv-age-confound.html` carried 25 published numbers that no CLAIM marker bound. A re-run at
20,000 patients and 112,200 nights reproduces 25 of them, and the paper now binds each one to
`analysis/published-numbers/hrv-age-confound-2026-11-29.json`. Five further numbers carry no marker
and the record says why for each. Two digits in §3 do not reproduce under the current code, and the
record logs both with the measured value beside the stated one. The grandfathered baseline shrinks
from 10 entries to 9.
