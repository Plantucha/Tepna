---
bump: patch
type: fixed
brief: none
---
`tools/cpap-corpus.mjs` now names each file that it drops. A file name outside the stock ResMed layout gets a problem row. A day reads "empty folder" only when its folder is empty. The therapy-hours total states the number of nights that it sums, and it prints "–" when no night carries a value. A computed day with a failed EDF read is now reduced coverage in the population verdict. `docs/CORPUS-LOCATIONS.md` now gives the correct exit code for a wrong-layout run.
