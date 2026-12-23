---
bump: patch
type: fixed
brief: FIXTURE-VERIFICATION-GATE-2026-07-14-BRIEF.md
---

`tools/verify-fixtures.mjs` refuses to stamp when the suite skipped the leg of a fixture that owes a stamp. An empty recording, or a stored export that does not parse, made the leg skip. The suite stayed green, and the tool stamped. A skipped leg of a different fixture does not stop the stamp.
