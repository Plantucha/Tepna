---
bump: patch
type: fixed
brief: none
---

The diff-scoped mutation gate read its generated set as keys alone. So a mutant generated in one module answered for an equivalence entry filed against another. The entry fell through every function-aware bucket into `not_decided`, and the run refused with exit 2 over a mutant it never had in scope.

`classify` now takes `generated` as a `(module, key)` pair and tests it with `claim_covers`, which #6511 wrote against the same defect one bucket over. A flat set of keys still works, so the `--selftest` pins and every earlier caller keep their meaning. An entry that names no module keeps the key-only reading and stays in the refusing bucket.

A late-settled survivor also read its module out of a map keyed on the diff text. That map is last-write-wins, so a shared key could label the survivor with the last module generated. The survivor now carries the module of the isolated run that settled it, and the key-keyed map is gone.

717 of the 822 entries in `tools/mutate-equivalence.json` name no function. 10 keys carry more than one module. Heron measured the case on #6484.
