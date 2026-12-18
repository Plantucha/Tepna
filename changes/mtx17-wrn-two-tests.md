---
bump: patch
type: fixed
brief: none
---

Two capture-host tests stop passing over a population that they did not read (Shrike 952).

A test in `test_mutation_exclusions.py` asserted `rows == [] or rows[0]["why"]`, and the first half always held. Two tests now pin each arm: a refusal with no separator gives no row, and a refusal with one keeps the whole why.

The README test in `test_equivalence_ledger.py` skips with a reason when the tree has no JS lane, as its sibling tests do. It read one ledger and passed before.
