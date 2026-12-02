---
bump: patch
type: fixed
---

The capture clock now ends an absorbed civil shift when the last sample file closes.

Before, `_now()` ended the shift only when it read an open count of zero. A runner that opened its file before its first stamp showed a count of one. That runner kept the frame of the previous session.

`writers.py` now counts each close that leaves no sample file open. `_now()` records that count when it absorbs a shift. A later count means the protected files have closed, so `_now()` returns to civil time.

The check now runs before every other branch of `_now()`. A step that arrives with the first stamp of a new file can no longer add to the old shift.
