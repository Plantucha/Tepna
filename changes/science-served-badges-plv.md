---
bump: patch
type: fixed
brief: none
---

The served Science page (`docs/Science.html`) now carries the badges that #6534 added to the root page. Each pilot result is `experimental`, and the hero reads "Illustration · no data".

The builder never rewrites this page, because `suite.manifest.json` lists it under `deploy.delinkPreserve`. Thus the edit is by hand. After the edit, the served page differs from the root page only in the tool links that it leaves out. That delta is 19 lines, as before.
