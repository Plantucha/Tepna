---
bump: patch
type: fixed
---

fix(capture-host): the swallowed-argument count sees an argument removed at the end of a call, and reads the def of a fake in its own scope

`mutation_swallow.py` counts the surviving mutants that a fake lets through. Two faults made its
counts wrong (board #27085, ruling #27088 point 4).

- `call_argument_of` compared the arguments of the two lines in pairs, and the compare stopped at the
  shorter list. A removal at the end of a call (`send(a, b)` to `send(a,)`, or the loss of
  `timeout=5`) gave no result. The function now finds a removed argument at each position, for
  positional and keyword arguments, and names the argument that went.
- `swallowing_fakes` kept one def for each name in the file, so the last `def fake` answered for
  each test. A name in a `setattr` now resolves to the def in scope at that call: the function of
  the call, then each function around it, then the module. Two defs of the name in one scope give
  no row, and the new field `ambiguous` of the result counts those cases.

The counts `call_argument` and `attributable` of an earlier run were too low. No record of old
counts is in the repository, so none changes.
