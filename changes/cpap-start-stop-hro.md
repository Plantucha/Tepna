---
bump: patch
type: fixed
brief: none
---

A click on Start no longer deletes the CPAP recording of the session before it.

- **The auto-start and a click at the same time.** While the click opens the link, the auto-start gets the answer "already". It counted that as its own start and judged it false after 5 seconds. Then it deleted the files of the earlier session. It no longer counts or judges the start of another person. A new start also forgets the earlier files before it connects.
- **A stop by hand.** The intent goes on record before the stop runs. A poll during the stop no longer deletes a recording that is younger than 4 minutes.
- **A start during a stop** now says that a stop is in progress. It said that a start was in progress, and no stream followed.
