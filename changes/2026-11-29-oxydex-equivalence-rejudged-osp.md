---
bump: patch
type: fixed
brief: none
---

Re-judge the thirteen oxydex-dsp survivors of the 2026-11-29 sweep. The sweep
filed all thirteen as EQUIVALENT-ON-PROBE. Only five carry a proof.

A constructed input separates eight of them. Seven now have a kill test, and a
hand plant of its own mutant reds each test. The eighth is the RTC sidecar-empty
guard. It does not run headless, so a source assertion pins it, as its neighbours
do.

The sweep mis-read two of the thirteen, rather than leaving them unmeasured. It
excused the sidecar guard on reachability. That excuse is what makes the guard a
real gap, because `A && B` is `B` and `A || B` is `true`. It excused the
stale-vo2est block on the equal case alone. The unequal case is the whole purpose
of that block.

The sweep called the other five boundary mutants unmeasured. Each boundary turns
out to be an ordinary value of its series: a whole bpm, a whole minute of interval
spread, a three-decimal index, and a published SHHS quintile cut.

The five genuine equivalences enter `tools/mutate-equivalence.json` as
`equivalent`. Each argument covers the whole input domain. None of them rests on a
battery that found nothing. The chirp-kernel entry names the reason the sweep gave
for it, and gives the one that holds instead.

I planted each of the five against the whole suite before I wrote its entry. All
five survive it. Each plant moves one assertion, and a plant of a bare comment
moves the same one. That assertion holds a digest of `oxydex-dsp.js`. It reads the
source text and not the computation, so it decides nothing here. Judge a plant on
the failing assertion NAMES, and never on a COUNT.

No DSP source moved, so `manifestHash` and `computeHash` stay as they are.
