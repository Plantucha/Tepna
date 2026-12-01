---
bump: patch
type: changed
brief: none
---

Five mutation-kill test groups for the app shells of OverDex, OxyDex, PpgDex, PulseDex and resp-acc-analysis. They pin the 28 REAL survivors of Shrike's `MUT-2026-12-01-*-app.md` sweep. The groups change `tests/dex-tests.js` only, so no source file and no bundle moves.

Neither runner evaluates a `*-app.js`. Each group therefore extracts the shipped expression by an anchored regex and runs it. The PpgDex absence group already uses this pattern. Shrike's 3 UNSURE and 2 EQUIVALENT rows stay open survivors.
