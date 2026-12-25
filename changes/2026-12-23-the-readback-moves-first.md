---
bump: patch
type: fixed
---

**A readback of the ring's own clock now moves the ring before any fit runs.** The Integrator fitted the clocks on the unmoved events. A ring that was 30 minutes late then moved by its readback. The pooled fit also moved the correct CPAP by 30 minutes, the other way. No event fused. Now the ring moves first, and the fits read the moved events.

Each record moves by its own readback. Before, one readback moved each record of the node. It also moved a record with a different readback, or with a suspected clock reset. A record that has no readback stays, and `clockSkew.notApplied` lists it, unless a comparison of events names it. That list also names a delay that stays after the readback, and such a delay moves nothing.

A readback can also find that the ring's clock is right. That result now counts. Before, two late partners moved a correct ring, and the page called the ring's clock wrong. Now the ring stays. The page names the partners as the clocks to check, and `clockSkew.notApplied` lists the finding.

A readback says nothing about another record of the same ring. A late night with no readback thus still moves when a second night has one. A heart rate must confirm that move, and the night with the readback takes no part in that test. It stays when the record with the readback shows the same delay, because the partners are then the late ones. Each entry of `clockSkew.pairs` now names its two records, in `aRec` and `bRec`.

A late node with two records now moves. The check read the two halves of the node as partners of each other, so it refused the finding.

The page line for a readback now says that the device clock gave the shift. It printed an empty partner list and `null×` before.

A readback moves the whole record, with its heart rate and its beats. A quiet night with a heart rate and no event moves too. The search for a clock shift by heart rate reads such a record as measured, so it never suspects it.
