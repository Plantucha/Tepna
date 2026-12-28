---
nodes: []
bump: patch
type: fixed
---

fix(tools): the OxyDex probe battery has a case on each present label edge

The probe battery of `oxydex-dsp.js` is older than three rules that it tests. No case sat on a flat
run of 300 s, on a ceiling run of 600 s, on 10 % of the record, or on 59 measured rows. No case had
an absent first stamp together with a gap. Nine real changes to those lines read as equivalent.

The battery now has a case on each edge and one just below it. Its comments no longer name rules
that are gone. The suite has a leg on each of the three label edges and one just below it. No DSP
file changes.
