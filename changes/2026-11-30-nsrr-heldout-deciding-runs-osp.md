---
bump: minor
type: added
---

The four NSRR pool scorers now have a DECIDED status over records they had never seen: two FAIL, two
PASS.

`HELD-OUT-BAND-CAMPAIGN-2026-09-22-BRIEF.md` §5a froze a band per scorer and commit `de6f819bd` landed
it; §5c said in as many words that a declaration decides nothing until a run over unseen records emits
the verdict. These are those runs. Each one scored the held-out slice §5a named — positions 61-560 of
`shuffledOrder(ids,'shhs1')` for `nsrr-aai-validate` and 301-800 for the other three, through the pool's
`--skip` — from the canonical TrueNAS trees, on 6 workers, and every verdict's `criterion.preStated`
names `de6f819bd`, so git shows the band preceded the run.

| scorer | statistic | value | n (of 500 offered) | FROZEN band | status |
|---|---|---|---|---|---|
| `nsrr-aai-validate` | median AAI / expert arousal index | 0.3047 ±0.0299 | 494 (6 excluded) | 0.8-1.25 | **FAIL** |
| `nsrr-ahiest-validate` | median paired gain, ODI4 vs Kulkas | +10.5 ±0.9554 events/h | 500 | > +0.5 | **PASS** |
| `nsrr-oxstat-validate` | median ODI-4 change when flagged samples are nulled | −0.5 ±0.1159 events/h | 457 (43 excluded) | \|Δ\| ≤ 0.5 | **PASS** |
| `nsrr-resprate-validate` | median scorer − belt, control-clean | −4.64 ±0.2657 brpm | 310 control-clean (190 excluded) | \|bias\| ≤ 2 | **FAIL** |

The two FAILs are the campaign working. A band written before the run and missed by the data is a
decided result: the AAI scorer reads about three tenths of the expert arousal index on unseen records,
and the respiratory-rate scorer sits 4.6 brpm below the belt. `oxstat` landed exactly ON its edge, which the
frozen closed band includes — a pre-stated rule applied, not a margin.

`analysis/nsrr_heldout_band_runs_2026-11-30.json` holds the four run records, pooled figures only per the
owner's NSRR ruling: the slice, the two trees, the scored and excluded counts, and each verdict object.
The four `tools/verdict-adoption.json` notes carry the decided figure in place of "a declaration is not
yet a decision over this corpus". The brief ticks its second box, with §5d beside it.
