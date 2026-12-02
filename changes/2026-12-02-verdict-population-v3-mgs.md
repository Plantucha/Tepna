---
bump: patch
type: fixed
---

Five verdict tools now report the right population, result and bar (Tern batch 22, F1 to F5).

`ci-step-parity` gave a NOT_RUN verdict a non-null result. The contract refuses that object. It now writes a null result and validates before it prints.
`commit-shape` counted only the first detector rows. A FAIL from the root detector alone read over zero rows. The population now holds the rows of both detectors.

`consensus-refpick-dissent` left the fourth FAIL leg out of the criterion and the population. A declared file with no call site is now in both.
`corpus-census` counted the files that remain in diff mode. A diff that only removes files read SHORTFALL over zero rows. It now counts the removed files too.

`corpus-scope` stated `eq` over every documented root, but the PASS test needs one counted root. The two census verdicts now state `gte 1`, and the excluded roots stay in the population.
