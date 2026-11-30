---
bump: minor
type: added
---

The four NSRR pool scorers now declare the band that HELD-OUT-BAND-CAMPAIGN-2026-09-22-BRIEF §5a froze,
and the pool can score the held-out half of its order.

`nsrr-aai-validate`, `nsrr-ahiest-validate`, `nsrr-oxstat-validate` and `nsrr-resprate-validate` each
export `CRITERION` + `verdict()`. Every one names commit `de6f819bd`, which froze the band, in
`criterion.preStated`, so git shows the band came before the run — the brief's §2.1 and §2.3 rule, and
the reason all four read UNKNOWN until now. `poolVerdict` spreads `CRITERION` whole, so the sha needs no
new pool field.

The bands, as frozen: aai PASS inside the closed ratio band [0.8, 1.25]; ahiest PASS above +0.5
events/h of paired gain, FAIL below −0.5, SHORTFALL between; oxstat PASS within ±0.5 events/h of ODI-4
change; resprate PASS within ±2 brpm of the estimate-minus-belt bias over control-clean records. Each refuses
under 100 records with UNDERPOWERED and names the minimum and the count as numbers, and each reports a
null statistic as UNKNOWN rather than as a PASS at 0. The contract's `direction` vocabulary holds no
strict form, so ahiest declares `gte` 0.5 and `verdict()` applies the band as written, which is strictly
greater; the file says so where a reader meets it.

`--skip N` drops the seen prefix inside the tool. A held-out run scores records the scorer has never
seen, and the seen set is a prefix of the named hash order, so dropping it by hand after a `--limit` run
would score every seen record a second time to report the unseen ones — and the run record could not
name the records it scored. The pure `sliceOrder` applies the skip BEFORE the limit, because
`--skip 300 --limit 500` means positions 301–800 and limiting first would cut the 500 out of the records
the skip was there to reach. A negative skip never wraps to the tail, where `Array.slice(-2)` would
quietly score the last two.

A skip over directory order refuses, for the same reason `--precision` refuses there. A dropped prefix
of directory order is a biased subset, and not the held-out half of anything. A skip past the end
refuses and publishes its population. A checkpoint scored from another position refuses, as one scored
under another seed already did. The header, the checkpoint and the results file all carry the skip.

A declaration decides nothing by itself. The four runs over unseen records — aai positions 61–560, the
other three 301–800 — are the work that moves these verdicts off UNKNOWN, and the brief's second
acceptance box stays open until they land.
