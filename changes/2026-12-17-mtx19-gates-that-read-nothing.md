---
bump: patch
type: fixed
brief: none
---

Five checking tools no longer report success over something they did not read. The fixture verifier needs the suite's own summary line before it stamps. The reader export refuses a registry that withholds nothing. An absent survivor ledger, an absent transcript folder and a `--range` with no value each refuse with exit 2.
