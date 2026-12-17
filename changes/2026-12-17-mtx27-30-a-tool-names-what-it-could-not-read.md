---
bump: patch
type: fixed
brief: none
---

Fourteen study and mutation tools name an input that they could not read or score. Eleven of them now exit 2 in place of 0. `mutate.mjs` refuses to start over a leftover mutant that it could not restore, and it keeps the backup when a restore fails.
