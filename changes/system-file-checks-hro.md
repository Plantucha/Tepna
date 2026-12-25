---
bump: patch
type: fixed
brief: none
---

The check of the installed system files compares more, and its exit code says more.

- The check compares the mode and the owner of each file, not only its content. A helper that lost its execute bit is now drift, and an install repairs it.
- A file, a mode or an owner that the check cannot read is a state of its own. It never reads as "in sync".
- The check now compares three units that only some boxes have. An absent one counts nowhere, and an install does not add it.
- A reload that fails after an install gives exit code 3, and the report prints the command to run. The deploy script, the root helper and the updater keep that failure.
- An install reloads only the subsystem whose files it replaced.
- An argument that the check does not know gives exit code 64. The check then reads and writes nothing.
- A failed install of an absent file now says that it failed.
- The installer of the fold timer writes an old stamp again when the timer does not run. Before, the start of the timer could begin a full fold at once.
