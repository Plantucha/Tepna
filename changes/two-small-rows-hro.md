---
bump: patch
type: fixed
brief: none
---

- **The stop of the daemon has a limit on its last step too.** That step writes a log line, and a stuck thread can hold the lock of the log. A second timer now ends the process 10 s later, with the same exit code.
- **The adapter comparison refuses a pair of nights that cannot answer its question.** It refuses a night with two radios, two nights with one radio, and a night that names no radio address. The report gives the reason and prints no table.
- **The report states the limit of the adapter stamp.** The stamp names the radio of the box at the time each LINK file opened.
