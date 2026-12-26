---
bump: patch
type: fixed
brief: none
---

**The three-sensor hat with one correlation for each pair now gives the same answer in each unit.**

- The solver used fixed limits. It refused a triple with two possible answers in bpm. It accepted the same triple in a very large or a very small unit.
- The solver now scales the three variances first. It gives each σ, each quoted root and each residual back in the unit of the caller.
- Three variances of 0 get their own refusal, `pair-variance-zero`. Variances too small for the solver get `pair-variance-too-small`.
- The critical correlation of a triple had the same fault. For one made-up triple it was 0.141 in bpm. In a unit 100,000 times smaller it was -0.022. It is now 0.141 in each unit.
