---
bump: patch
type: fixed
brief: none
---

One test premise in `test_nightqc.py` mixed two clock frames (Tern batch H-1, board #11338).

The premise of `test_summarize_pools_a_crossing_when_this_folder_OPENS_AFTER_NOON` passed an INSTANT to `prev_probe_window`, which compares it against the FLOATING `_midnight_of`. The difference therefore moved with the reader's zone. The premise read 08:30 in `Asia/Kolkata` and in `Pacific/Kiritimati`, and the assertion failed there. `nightqc.floating_stamp_s` reads the stamp now, and the `_utime` calls keep their instant.

Measured: the test failed in `Asia/Kolkata` and `Pacific/Kiritimati` before this change. It passes in `UTC`, `Asia/Kolkata`, `Pacific/Kiritimati`, `Pacific/Pago_Pago`, `Asia/Tokyo` and `America/New_York` after it. The whole file passes in `UTC` and in `Asia/Kolkata`: 455 tests each.
