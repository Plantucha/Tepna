---
bump: patch
type: fixed
brief: none
---

**The OverDex seal reader refuses bytes after the payload.** The signature holds the header and the payload only, so nothing checks a byte after them. The page now refuses such a seal as `payload`, and names the count of bytes.
