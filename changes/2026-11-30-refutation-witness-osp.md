---
bump: patch
type: fixed
---

A REFUTED verdict from the diff-scoped mutation gate now names a test that observed the mutant, and
reads its second vote from a process the gate itself started.

REFUTED is the one verdict in this gate that tells a reader to DELETE a recorded equivalence claim.
Two defects made that instruction cheap to issue and impossible to check. The corroborating re-run
called `mut.run_one(..., reuse=True)` and then read `exit_code_by_key` out of the reused scratch tree's
`.meta` — a file the FIRST sweep wrote. Nothing cleared the key and nothing checked the file had
moved, so a re-run that died before pytest recorded anything left the first sweep's exit code to
answer as the second vote. And whatever that vote said, the gate kept one integer per mutant and no
test name, so nobody could separate a real detection from a run that died before collection.

#6328 measured the pair together: 8 of 8 claimed keys printed the corroboration line after every
isolated re-run died of pytest exit 4, and proving those corroborations false cost a full re-trace
because nothing on disk named the tests the gate asked for.

`witness_run` replaces both halves. mutmut activates a mutant from the environment, so the run needs
no mutmut invocation and no second generation pass: it runs pytest directly in the scratch tree mutmut
already built. The exit code is that process's own and the node ids come from that run's summary, so
neither can be a value an earlier sweep left behind. `refutation_witnessed` then requires two trusted
kills AND at least one named test, and the verdict carries the names under
`refutation_witnesses`. A kill that names no test fails closed, because it is indistinguishable from
a run that collected nothing.
