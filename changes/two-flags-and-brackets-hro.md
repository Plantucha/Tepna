---
bump: patch
type: fixed
brief: none
---

**`nightcheck.py` refuses a flag that it does not know.** An incorrect flag name had no effect and gave no message.
The report then read the default folder, and the command exited 0. The command now names the flag and exits 2.

**The test of a storage target works for an IPv6 address.** The settings keep the address in brackets, and `ssh`
cannot read that form. The test now gives `ssh` the address with no brackets.
