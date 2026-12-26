---
bump: patch
type: fixed
---

fix(tools): the equivalence ledger loses six entries that the source no longer supports, and three tests kill the mutants they excused

A second run of the ledger entries (board #27081, ruling #27088) found entries that differ from the
source of today. `tools/mutation-suite.mjs` keys an entry on its text only, so each of them still
excused a mutant.

- Removed: `glucodex-dsp.js` `for (let i = 0; i < n; i++)` (two entries with one text key),
  `pulsedex-dsp.js` `_meanRRs > 0`, `cpapdex-dsp.js` `odi: hours > 0` and `analyzedHours: hours > 0`,
  and `ecgdex-dsp.js` `r.durSec != null && isFinite(r.durSec)`.
- The nine mutants that those entries matched ran again. Five died under the tests of main. Three
  of the other four have a new test. `G.detectClampSaturation(null)` is unjudged and reads no member.
  `U.lombScargle([])` has no VHF band, never 0. An ECGDex result with no duration has no motion span,
  never 0 ms.
- The fourth, the loop of `spikeAt` in `glucodex-dsp.js`, is equivalent. It has a new entry with the
  proof from the code.

No DSP source changes, so no bundle moves.
