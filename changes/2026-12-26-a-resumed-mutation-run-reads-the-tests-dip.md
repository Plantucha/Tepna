---
bump: patch
type: fixed
---

fix(tools): a resumed mutation run refuses the verdicts of an older test suite

`stmt-delete` and `extreme-mutate` kept the verdicts of an earlier run when only the tests had changed. A
`--resume` run now also compares a hash of the files under `tests/`, and starts from zero when it differs.
`survivor-witness` compares its probes, not only their number. The first record after a torn line stays in
the resume file.
