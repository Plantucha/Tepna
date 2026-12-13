---
bump: minor
type: added
brief: RESIDUE.md
---

### ECGDex and PulseDex publish DFA α2 and TINN

- Both nodes compute `dfa2`, the long-term scaling exponent over box sizes 16 to 64 beats (Peng et al. 1995, Chaos, doi:10.1063/1.166141). It reads the series and the stretch mask that DFA α1 reads.
- A scale gives a point only when it holds at least four boxes. Fewer than three such scales give null.
- An absent α2 names its cause. ECGDex writes `dfa2Reason`, and PulseDex writes a basis with `short-series` or `too-few-scales`.
- DFA α1 keeps its old value to the byte. Both nodes now share one scaling helper for the two exponents.
- Both nodes compute `tinn`, the base width of the triangle fitted to the interval histogram (Task Force 1996). The bins are 1/128 s wide. An empty base gives null. One occupied bin gives the two-bin floor of 15.6 ms.
- The ECGDex summary export carries `tinn` in its time block. Its nonlinear block carries `dfaAlpha2`, with `dfaAlpha2Reason` when α2 is null.
- The ECGDex HRV table and the PulseDex table and CSV show both rows. The PulseDex node-export does not carry them, the same as DFA α1.
- The PulseDex cross-night block trends `dfaAlpha2` beside `dfaAlpha1`. A stored row without `dfa2` reads null.
- Both registries grade `dfaAlpha2` emerging and `tinn` validated.
- The new test group holds 46 legs on synthetic records. Against the DSPs on main, 28 legs fail, and the two α1 identity legs pass.
