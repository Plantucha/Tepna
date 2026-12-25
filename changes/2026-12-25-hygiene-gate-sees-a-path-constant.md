---
bump: patch
type: fixed
brief: none
---
The capture-host mutation check no longer stops on two card tests. `test_monitor_pi_card.py` and `test_monitor_ppi_card.py` counted call sites in `capture.py` and `polar_pmd.py` through a path constant and a raw read. Under mutmut that read gave the generated file, so the count was wrong, the test failed and no mutant was checked: PR #8916 gave UNKNOWN, with 0 of 42 checked. The 8 reads now go through `tests/_srcscan.module_source`, which skips only on a generated file.

The mutation hygiene gate now sees this form: a module-level path constant that names a mutatable module, passed to any call. Before, the constant read nothing and the call named no file, so the gate stayed green.
