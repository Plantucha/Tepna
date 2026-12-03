---
bump: patch
type: fixed
brief: none
---

`tools/name-lease.mjs` refuses a scan that read 0 refs. Before, it emitted PASS over `refsScanned: 0`, so it called a name free and examined no branch (Tern batch 108 A4). A scan with no `origin/main` ref refuses too, because the first rail examined nothing.

The verdict now carries `mainCommitDate`, the commit date of `origin/main`. The text output prints it under the result, because the answer is only as fresh as the last fetch (A5).
