---
bump: patch
type: fixed
---

HRVDex: a commit of rows no longer stops when the page lacks the upload zone, the empty state or the main panel. The commit skips each absent panel. Before, the commit stored the rows and then threw, and the export bar and the sidebar card did not update.
