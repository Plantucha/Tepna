---
bump: patch
type: changed
brief: HELD-OUT-BAND-CAMPAIGN-2026-09-22-BRIEF.md
---

The OxyDex respiratory-rate and AAI surfaces now carry the result of the held-out runs, and the
respiratory-rate guide card names the search band the code actually has.

The deciding runs of 2026-11-30 read FAIL for both proxies against bands frozen before the run.
`nsrr-resprate-validate` read a median bias of the estimate against the belts of -4.64 breaths per minute (+/-0.2657,
n 310 control-clean of 500 offered) against a band of +/-2. `nsrr-aai-validate` read a median
AAI-over-expert-arousal-index ratio of 0.3047 (+/-0.0299, n 494 of 500 offered) against a band of
[0.8, 1.25]. Both numbers reached the adoption ledger and neither reached a reader of the app.

Three changes to the reader's surfaces:

- The respiratory-rate card of `OxyDex Reference.html` said the search runs over 0.15 to 0.40 Hz.
  `_respRateProxyWindow` in `oxydex-dsp.js` scans 20 bins of **0.13 to 0.33 Hz**, so the only values
  the metric can report are 7.8 to 19.8 breaths per minute. The card now names that band and that
  range. Its norms table offered the rows "20 to 25" and "more than 25 or less than 10", which no
  value can reach, and the table now covers the reportable range and says what a value at the
  ceiling means.
- The same card and the AAI card now carry the held-out numbers with their populations. The
  reference band of the belts is 6 to 30 breaths per minute, so the truncated search explains the
  sign of the respiratory-rate bias.
- `breathsPerMin` moves from `emerging` to `heuristic` in `oxydex-registry.js`, and the guide badge
  moves with it. The registry's own adjudication rule of 2026-08-16 reads "anything the code itself
  hedges -- `proxy`, `-equiv`, `~est` -- is heuristic", and this metric carries that hedge in its
  own label and in the name of the function that computes it. `aai` already sat at `heuristic` and
  stays there; its citation gains the held-out ratio.

No measured value moves. `OxyDex.html` moves `manifestHash` 4577adb8e56f to 0b9b4d783e0a and
`computeHash` 0154fc7c4bee to fb7a56947825, because the registry sits inside the compute closure.
Over the six re-recorded goldens and `provenance/OxyDex.json`, every changed line is a hash line and
no exported number moves: the registry grade and citation reach the evidence badge and reach no
export.

Both residue rows stay OPEN. They ask whether the scorer is wrong or the band encoded an agreement
nobody should have expected, and that question is not answered here.
