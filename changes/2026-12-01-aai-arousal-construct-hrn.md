---
bump: patch
type: added
brief: AAI-AROUSAL-CONSTRUCT-2026-12-01-BRIEF.md
---

**Diagnose the AAI/expert-arousal gap: the band, not the detector.**

The held-out run of 2026-11-30 decided that OxyDex's AAI reads **0.3047** of the expert arousal index
against a band frozen at [0.8, 1.25]. A ratio could not say why, because an under-counting detector
and a subset detector give the same number and ask for opposite remedies.

`tools/nsrr-aai-overlap.mjs` separates them by temporal association, with its threshold frozen in git
before the run. The statistic is a **lift** — per-record precision divided by the share of the night
the tolerance-expanded arousal windows cover — because expert arousals cover a median 11.6 % of a
SHHS1 night, so raw precision alone measures the window and not the detector.

On the SAME held-out slice (positions 61–560 of the `'shhs1'` order, 493 of 500 scored):

| measurement | value |
|---|---|
| median lift over the analytic null | **1.8107** ±0.1733 |
| median lift over an independent shift null | 1.791 ±0.193 |
| records above their own chance rate | **347** of 493 (p < 1e-12) |
| median recall of expert arousals | 0.0355 |
| AAI / expert on matched per-sleep-hour denominators | 0.4485 (from 0.3047) |

**The AAI's pulse surges ARE expert arousals** — they land on them 1.81× as often as chance, under two
nulls that agree to within 0.02 — and it is a **sparse** subset, which marks about 1 arousal in 28. A
measured **1.382×** of the gap is normalisation and not detection: the expert index is per hour of
scored sleep and the shipped AAI is per hour of recording. OxyDex cannot close that gap on this input,
because it holds no sleep-time estimate there.

So the FAIL is a band that demanded agreement the tree had already measured as absent:
`OxyDex Reference.html` has published "AAI runs at 0.236× the scored arousal index" since 2026-09-15,
2.5 months before `de6f819bd` froze the band.

**This changes no constant.** The band stays frozen, no constant moves, `tools/nsrr-aai-validate.mjs` is
unchanged, and the residue row stays OPEN — the remaining question is a judgment no coder holds. The
run reproduced the campaign's ratio to every printed digit from an independently written scorer, so
both speak about one population.

The run record is `analysis/nsrr_aai_overlap_2026-12-01.json`.
