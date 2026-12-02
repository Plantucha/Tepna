---
bump: patch
type: changed
brief: none
---

Move the capture-host mutation gate to mutmut 3.9.0, with the read the pin's own comment demands. Dependabot #6597 moved `requirements-dev.txt` alone, so `tests/test_dev_requirements.py` refused the pair: the workflow still installed 3.8.1, and no entry recorded a read of 3.9.0.

- `requirements-dev.txt` pins `mutmut==3.9.0`, and its comment carries the measurement.
- `.github/workflows/capture-host-ci.yml` installs the same pin, because the two pins must agree.
- `MUTMUT_PYTEST_VERIFIED` records 3.9.0 against pytest 9.2.0.
- The control `test_a_mutmut_bump_nobody_read_is_refused` moves its example to 3.10.0. A refusal control must name a pin the live table does not hold.

The read, through the committed instrument `tools/mutate_set.py`. It returned `mutant-set-diff` PASS over 141 of 141 declared modules, with 80772 named mutants on each side, 0 moved and 0 reordered. So this bump re-baselines no survivor. The generated code differs in one line class only, where 3.9.0 appends a comment to each `MutantDict` declaration. 3.9.0 reads the public `item.nodeid`, as 3.8.1 does, so the October private-attribute break cannot return. The suite reads 13772 passed and 3 skipped under the new pair.

One cost, and it is a named absence by design. The 12 `generator` records in `tools/mutation-sizes.json` carry 3.8.1. `mutation_diff.remembered_mutants_size` reports each as unknown under the new generator, never as a size nobody measured.

Each session owes its own venv the upgrade, because a local `mutate_diff` reads the installed mutmut. `devfloors` reports `OFF_PIN` until then.
