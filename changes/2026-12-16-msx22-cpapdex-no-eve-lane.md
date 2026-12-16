---
bump: patch
type: fixed
brief: none
---

- CPAPDex: a session with no EVE lane now counts no events. Its `nEvents` reads null, not 0 (Shrike 1920 A1).
- The session row prints "no event lane" for that session. An EVE file that scored nothing still prints "0 events".
