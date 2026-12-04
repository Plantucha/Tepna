<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
**Status:** DONE — 2026-12-02 · **Created:** 2026-12-02 · **Relates:** `AAI-AROUSAL-CONSTRUCT-2026-12-01-BRIEF.md`, `HELD-OUT-BAND-CAMPAIGN-2026-09-22-BRIEF.md` §5a and §5d

# The AAI holds against no cortical arousal reference

## 1 · The judgment the row left open

The held-out run of 2026-11-30 read the AAI at **0.3047** of the expert arousal index over 494
records, against the band **[0.8, 1.25]** that `de6f819bd` froze before the run.
`AAI-AROUSAL-CONSTRUCT-2026-12-01-BRIEF.md` then measured the mechanism. The pulse surges ARE
arousals, at a median lift of **1.8107** over two agreeing nulls. The two indices still count
different events over different hours.

That brief answered the measurement and left one item open. It names the item: "whether to rename the
AAI, re-grade it, re-base it on a different denominator or hold it against a different reference is a
judgment, not a measurement, and no coder holds it."

CLAUDE.md §7 asks a session that holds a recommended option to take it and to report it. I hold one,
so this brief decides. The owner overrules it at any time.

## 2 · What I verified first, and never from the row

| premise | evidence |
|---|---|
| The grade already reads `heuristic` | `oxydex-registry.js:219`, whose cite also carries the FAIL and its figures |
| The guide already refuses the clinical reading | `OxyDex Reference.html:1574` names both runs, 0.236× and 0.3047 |
| The run record decides FAIL | `analysis/nsrr_heldout_band_runs_2026-11-30.json` at `4bf99952d`: result 0.3047, half-width 0.0299, checked 494 of 500 eligible, 6 excluded |
| The pipeline decided results, and no scorer broke | `nsrr-ahiest-validate` PASS at a median paired gain of 10.5 events/h, `nsrr-oxstat-validate` PASS at −0.5 events/h, `nsrr-resprate-validate` FAIL at −4.64 brpm |
| The construct brief's §7 finding already landed | `nsrr-adapter.js:234` writes `motion: null`, and `oxydex-dsp.js` carries `_motionAbsent`, so that finding owes no row |

One correction rides here, because a row never changes after the fleet appends it. The scorer scored
500 records, and the verdict checked 494 of them. The row reads "494 scored records of 500 offered".

## 3 · The decision

1. **The expert cortical arousal index retires as a validation reference for the AAI.** No band holds
   the AAI against that index again. The two indices count different events, and the repo measured
   that 2.5 months before `de6f819bd` froze the band.
2. **A future AAI band pre-states the construct and the denominator it compares, or the tool states no
   band.** A band over "an arousal index" alone repeats this FAIL at a new threshold.
3. **The 2026-11-30 band stays frozen, and its FAIL stays a decided result.** The campaign worked as
   designed.
4. **The row closes as `answered` against this brief**, on the next RESIDUE-only PR the fleet opens.

**The owner keeps the name.** A rename is a matter of taste, and I hold no measurement that picks a
word. The measurement does bound the problem: the ODI-4 term carries 52.8 % of the numerator, so half
of an index named for arousals counts desaturations.

## 4 · The options I rejected

| option | why I refused it |
|---|---|
| Re-grade the AAI | `oxydex-registry.js:219` already reads `heuristic`, the lowest tier, and already cites this FAIL |
| Re-base the AAI on sleep hours | OxyDex holds no hypnogram on this input, so it cannot measure a sleep hour here |
| Widen, re-aim or re-state the band | A band rewritten after its own number is a number, not a test (`VERDICT-CONTRACT-2026-09-21-BRIEF.md` §1) |
| Fit the 0.3047 as a scale factor | A factor fitted on the held-out slice spends that slice, and a subset cannot scale onto its superset |
| Log a second residue row | The open row already states the finding, and a new row adds no judgment |
| Edit `tools/nsrr-aai-validate.mjs` | It reproduces the shipped metric faithfully, which is what a deciding tool owes |

## 5 · What this does not license

- No constant moves, and no DSP changes. This brief carries no code.
- No surface renames the AAI today. The owner holds that word.
- No run re-scores the held-out slice. The slice stays spent.

## Done when

- [x] every premise reads from the tree or the run record, and not from the row — **§2**
- [x] the decision names the reference it retires, and the band it leaves frozen — **§3**
- [x] the rejected options each carry a reason — **§4**
- [x] the taste question goes to the owner, and names what the measurement bounds — **§3**
- [x] this brief names the closure form the next RESIDUE-only PR writes — **§3**, `answered`
