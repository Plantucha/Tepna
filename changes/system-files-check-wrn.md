---
bump: patch
type: fixed
---

**The check of the installed system files no longer reads "in sync" over a fault.** A reload of systemd or udev that fails now gives a non-zero exit, and each later install tries it again until it works. A file with the right content and a wrong mode counts as drift, and the install repairs it. Four files that the box can carry are now checked, but only where they are already installed. The updater writes one warning line for each check script that is absent.
