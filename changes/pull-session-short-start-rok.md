---
bump: patch
type: fixed
---

**The O2Ring pull refuses a START reply with no size, and a recovered commit no longer writes the disk size as the reported size.**

- A FILE_START reply shorter than its 4-byte size field was read as a smaller size. For example, a 2-byte reply of a 392-byte file read as 92 bytes. The second pass then committed those 92 bytes as the session. Now the session gets a FAILED row with `failure: short_start_reply` and a null reported size. The pull then goes on to the next session. The same check applies to the START of a resume. It also applies to the re-serve START after an unanswered seek. A `.part` stays for the next pass.
- A restart records a COMMITTED row for a verified file. That row now takes its reported size from the VERIFIED row, or null when that row has none. Before, it wrote the size on disk.
