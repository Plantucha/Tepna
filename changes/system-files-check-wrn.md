---
bump: patch
type: fixed
---

**The check of the installed system files no longer reads "in sync" after a reload that failed.** When systemd or udev does not reload, a mark stays on the disk. Each later check then reports the owed reload, and each later install tries it again until it works. The updater writes one warning line for each check script that is absent.
