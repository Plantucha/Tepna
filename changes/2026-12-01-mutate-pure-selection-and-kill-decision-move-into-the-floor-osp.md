---
bump: patch
type: changed
brief: RESIDUE.md
---

`capture-host/tools/mutate_pure.py` was the weakest pin in `coverage_scope.py`'s
`UNMEASURED_BY_DESIGN` ledger: its own entry said the split "was never audited". Two decisions sat
outside the coverage floor with no test naming either. `load_cases` chose which tests become cases,
under which ids, bound to which parametrized values; `run_all` held the kill decision. Both can return
a WRONG answer instead of failing loudly, and both do it silently in the dangerous direction — a test
wrongly skipped contributes no verdict, so the mutant it would have killed reads SURVIVED.

The selection is now `mutation_pure.plan_cases` and the kill decision is `mutation_pure.first_failing`,
beside the `harvest_text` scan that moved earlier, inside the floor and covered by
`tests/test_mutation_pure.py` (16 new tests). `plan_cases` returns PLANS — `(case_id, fn,
kwargs)` — not callables, so the decision is assertable without pytest in the loop; building the
callable still needs `MonkeyPatch` and a temp directory, which stays in the tool with the mutants-file
read, the test-module import and the argparse.

The audit the pin never had found one real defect, fixed in the moved code. pytest accepts argnames
either as one comma-separated string or as a sequence, and the old line read only the string form:
`parametrize(("a", "b"), ...)` raised `AttributeError: 'tuple' object has no attribute 'split'`, and
the raise escaped `load_cases`, so one unusual mark cost the WHOLE run rather than one case. Measured
over all 432 `capture-host/tests/test_*.py` files: 7 files carry such a mark, and pointing the tool at
any list containing one produced no measurement at all. Those 7 now plan 238 cases and report 331
skips.

Equivalence, measured per file at `origin/main` `94201a547` over the same 432 files: on all 425 files
the old code could read, the case ids, the skip strings with their reasons, and the count of cases
called bare rather than through the fixture wrapper are IDENTICAL. The 7 remaining files are the ones
where the old code raised.

This PR also rewrites `coverage_scope.py`'s pin reason for the file. It now names what stays in the
tool and the three functions that moved. No bundle, no ledger and no exported value moved; this is capture-host Python
only.
