---
bump: patch
type: fixed
brief: none
---

- **The trio fold and the ring clock fit read a stored ring file to its real end.** Before, one second with no reading cut the recording there. A trailer with no end mark before it counted as samples.
- **The clock fit keeps a second with no reading as an absent value.** The seconds behind it keep their time.
- **The fold prints how many readings a decode left out.** It also prints each other warning of a child process. Before, those lines were lost.
