---
bump: patch
type: fixed
brief: none
---

- **The CPAP failover uses a free spare before the radio of the wearables.** It went in the order of the radio list. Thus it could take the wearables' radio while a spare was up.
- **One radio with two spellings gets one try.** The configuration permits a name or a lower-case address. The second try on the same radio looked like a failover to another one.
- **An unread list of radios does not prove an absence.** The log then says that only the configured radio looked.
