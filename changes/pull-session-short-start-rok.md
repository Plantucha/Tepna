---
bump: patch
type: fixed
---

**The O2Ring pull refuses a START reply that holds no size, and a recovered commit no longer writes the disk size as the size the ring reported.**

- A FILE_START reply shorter than its 4-byte size field was read as a smaller size. A 2-byte reply of a 392-byte file read as 92 bytes, and the second pass committed those 92 bytes as the session. Now the session gets a FAILED row with `failure: short_start_reply` and a null reported size, and the pull goes on to the next session. The same check applies to the START of a resume and to the re-serve START after an unanswered seek; a `.part` stays for the next pass.
- The COMMITTED row that a restart records for a verified file now takes its reported size from the VERIFIED row, or null when that row has none. It wrote the size on disk before.
