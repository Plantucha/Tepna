---
bump: patch
type: fixed
---

Two node-local profile surfaces that told the reader something untrue.

HRVDex built a seven-line auto-detect summary — measurement count, day span,
morning share, resting HR, HR range, observed max HR, and which profile fields
it auto-estimated — and wrote it into `getElementById('inferBanner')`. The
unified-panel rewrite had deleted that element. The write survived, the
`#inferBanner` CSS rule survived, and the `if (banner)` guard made the loss
silent: no surface told the reader that the summary went nowhere. The panel
carries the element again, directly under the auto-detect line whose style the
rule copies, and the element travels with the collapse toggle.

The OxyDex population-average caption read `Pop avg (male, entered age 49)` on a
first load. The age is `UP`'s own default and the sex is too, so the caption
dressed a population default in an entry's clothes — the one thing the shared
panel's `_origins` discipline exists to stop. The caption now asks
`upGivenBy()`, which resolves the ORIGIN through `DexProfile.resolve()` and
reads `male · default, age 49 · default` until the reader gives either one.

Both are reader-facing wording and markup. The regression net asserts the word
the helper answers AND that the caption calls it, because a correct helper whose
answer no surface reads is the dead-write class the first row came from.
