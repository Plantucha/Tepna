---
bump: patch
type: fixed
brief: none
---

Keep the newest drop on the OverDex page. When two drops read their files at the same time, the drop that finished last took the page. Thus a slow first night could replace the second night. A new drop that arrives while a run starts now also stops that run.

The final status now counts the files that failed, the files that wait for confirmation and the unreadable files. A file that no node can compute has its own count. A new drop also clears the result of the last run at once.
