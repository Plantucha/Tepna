---
bump: patch
type: fixed
brief: none
---

The mutation hygiene gate now sees a test that reads a module's source through its loader.

`capture.__loader__.get_source("capture")` names a module and no file, so the three earlier forms of the scan did not see it.
Under mutmut that read returns the generated module, and the run stops before the first mutant.
`test_heap_probe.py` held such a read, and it now uses `_srcscan.module_source`.
