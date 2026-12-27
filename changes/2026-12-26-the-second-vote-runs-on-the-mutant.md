---
bump: patch
type: fixed
brief: none
---

The mutation gate now takes its second vote on the mutant. It ran the second test run in the plain folder, where no mutant exists. Each real kill then came back as a pass, and the gate kept a claim that a test had refuted.

- The second run starts in the mutated copy. The gate first checks that the copy holds the mutant. If it does not, the claim reads as not checked.
- The second run passes no coverage flag. The mutation job in CI does not install that plugin, so pytest refused the command there for each claim.
- The second run skips the same single tests as the first sweep.
- Two functions can hold the same changed line. A claim for one of them no longer asks for a second run of a mutant in the other. A claim with no function still speaks for its whole module.
- When the gate refuses over an unsettled claim, it now also prints the other mutants that survived.
