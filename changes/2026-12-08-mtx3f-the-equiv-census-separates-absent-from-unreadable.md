---
bump: patch
type: fixed
brief: none
---

The source census of the open python survivors now tells an absent module from one it could not read. A read that throws answers `unreadable`, it names the errno and the file, and it moves the status to UNKNOWN. A census that placed no entry at all reports NOT_RUN with its counts in the reason.

Measured over 12 planted entries whose 5 modules throw EACCES: main reads PASS over 6 checked and exits 0. This reads UNKNOWN and exits 2. Over an all-unreadable set main throws a stack out of the verdict builder, and this reports NOT_RUN with a null result.

A proof of equivalence now refuses when the function calls `eval`, `exec`, `locals()`, `globals()` or `vars()`. Those five read a local through a string the mask blanked, so no reads is not the same as no proof. One of 148 capture-host modules holds such a call. Each token carries a left flank, because 11 of the 12 modules whose text matches hold `create_subprocess_exec(` and read no local.

The census over today's 26 open entries moves no class. Every row also names the file that served it, and both CLI returns exit through the shared status map.
