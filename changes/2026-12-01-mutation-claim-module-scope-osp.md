---
bump: patch
type: fixed
brief: none
---

The diff-scoped mutation gate matched a recorded equivalence claim on the mutation KEY alone. A key is the mutant's changed text.

A claim filed under `nightqc.py` therefore answered for an identical-text mutant in another module, and the corroborating re-run ran that stranger's mutant. The claim set now carries the module (`mutation_diff.claimed_pairs` and `claim_covers`). The ledger holds 10 keys today that more than one module files. The same change drops a keyless entry from the claim set, where an absent key stood in as `""` (§∅).

Second fix: a corroborating re-run that exits in pytest's own usage exit (4 or 5) ran no test. It now goes to `claimed_unchecked`, which says nothing about the claim. It no longer goes to the uncorroborated refutations, which presume a disagreement.

Heron reported both defects on board #10827. 15 new tests, and five hand plants. Each plant reds the one test that names it.
