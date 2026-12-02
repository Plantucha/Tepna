---
bump: patch
type: fixed
---

Five corpus tools now have a test for each mutation survivor that Tern batch 3 found in them:
`fold-generation`, `corpus-scope-core`, `regen-goldens-core`, `pat-matchrate-strict` and
`trio-fold-validity`. The new file is `tests/corpus-tools-mutant-pins-tests.mjs`, with 26 assertions.
No tool source changed, so no bundle moves.
