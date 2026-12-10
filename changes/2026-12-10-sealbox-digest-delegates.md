---
bump: patch
type: fixed
brief: none
---

Hand the sealbox digest helper's read loop to `hashlib.file_digest`, so the mutation gate can judge it.
