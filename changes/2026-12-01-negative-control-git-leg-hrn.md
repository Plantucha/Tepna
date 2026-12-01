---
bump: patch
type: fixed
brief: none
---

Skip only the negative-control leg that no tree outside a git checkout can reach, so a local mutation
run on `mutation_diff.py` is no longer blocked.

`capture-host/tests/test_mutate_diff_emit_scope.py` holds the negative control for the three early
returns from which `mutate_diff.py` calls `emit`. It writes a copy of the tool with the
`_timeout_retry` binding moved back below those returns, and it required each of three legs to crash
with `NameError`. One of the three cannot crash outside a git worktree, and the test looped over all
three in one case, so the whole control failed there.

The annotation-only leg is the one. Its path begins with
`git show <merge-base>:capture-host/<module>`, which no copied tree can answer. `mutate_diff.py` then
takes its documented fail-closed branch, keeps full scope, and reaches an `emit` call site BELOW the
moved binding — so the broken copy exits 0 and the leg reads as "the defect is gone". mutmut's scratch
is a `copytree` into `/tmp`, so this is every local mutation run on `mutation_diff.py`: reproduced
2026-12-01 in a non-git copy of `7058eda93` with `MUTATE_DIFF_PYTHON` resolvable, exactly as residue
`2026-11-30-a-negative-control-passes-only-inside-a-git-checkout` measured it —
`AssertionError: expected the crash, got 0`, with `"commitReason": "not run inside a git checkout"` in
the same verdict. The failure lands in mutmut's CLEAN-TEST pass, which stops at the first failure, so
stats collection returns 1, and the run tests no mutant of the module at all.

The three legs now move into `LATE_BINDING_LEGS`, and the test drives one leg per case. The annotation-only case skips where the tool cannot reach that early return, and it names the
leg and the reason; the other two cases stay real passes everywhere. This is the rule the file's own
`_inside_git_work_tree` docstring already states for the positive leg beside it — a leg whose claim is
unreadable in an environment skips there and says so. A loop had only two moves left, and both were
wrong: fail where the claim is unreadable, or skip the whole control and drop two legs that do run.

`DESELECTED_TESTS` in `capture-host/mutation_sweep.py` gains no entry, which is the point of the
shape. Deselection drops a test everywhere, including in CI, where all three legs run and the control
is at full strength. Measured in a non-git copy of the fix: `6 passed, 2 skipped`, no failure. Measured
in the worktree: `8 passed`.
