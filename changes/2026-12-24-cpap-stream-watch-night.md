---
bump: patch
type: fixed
brief: none
---

The CPAP stream check compares the therapy of a night with the live recording of the same night. It read three days before. A good recording of the night before then gave the result `ok` to a night with 470 minutes of therapy and no recording. Now the check reads from noon to the next noon and cuts each EDF file at these times.

An EDF file that states no start time counts as unreadable. When the night has no other recording, the result is then `unknown` and not `never-started`. The check also takes the reason for failed polls from the same night. When a file set starts after midnight, the check asks about the night and not about the folder date.
