---
bump: patch
type: fixed
brief: none
---

**The merge driver of the mutation ledgers keeps a deleted module deleted.** When one side deleted the last entry of
a module and its name, the driver wrote the name back with an empty list. A rebase then failed the ratchet test with
no conflict to see.
