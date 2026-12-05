<!-- SPDX-License-Identifier: Apache-2.0 -->
# SV-3 — sigma-no-reference v3: the unweighted hat on the 127-night corpus

**state:** PR-OPEN

**unit:** Write version 3 of `papers/sigma-no-reference.html`. Version 2 withdrew each fused-hat sigma and states no sigma for a device. Version 3 derives each sigma again with the unweighted three-cornered hat on the 127 trio nights.

**bird:** rook
**branch:** claude/sv3-rok
**worktree:** /srv/data/wt/wt-sv3-rok
**doc-search:** sigma-no-reference v3 reference-free sensor sigma three-cornered hat on the 127-night trio corpus

**stopping-point:** The five plan steps are done. The tool and its adoption row are commit f0f2f564e. The record `analysis/published-numbers/sigma-night-bootstrap-2026-12-05.json` names that commit as its producer. The paper has section 3.3 and Table 3b, and the index row follows it.

**next-step:** The walker lands the draft PR. After the merge, remove the worktree with `tools/wt-done.mjs` and release claim SV-3.

**done-when:** The paper states one sigma for each device from the unweighted hat, each with an interval, over one named night set. Each number has a CLAIM marker that a committed record resolves. The withdrawal banner states what replaced the withdrawn numbers. The row in `papers/papers.html` follows the paper. A draft PR passes `npm run check`.

## Prior work to read first

- `papers/sigma-no-reference.html`: the withdrawal of 2026-10-12 and the population run of 2026-10-21. The paper says that it owes the unweighted sigma.
- `briefs/TCH-FUSED-DEGENERACY-MECHANISM-2026-10-12-BRIEF.md` §8.4: the owner made the unweighted hat canonical.
- `analysis/published-numbers/tch-pooled-hat-2026-11-26.json`: the pooled hat over 127 nights and 2 268 258 pooled seconds.
- `analysis/tri_device_nights.json`: the 127 accepted nights and the 58 rejected nights, with the reason for each rejection.
- `papers/sensor-trio-nights.html` and `briefs/SENSOR-TRIO-NIGHTS-PAPER-BRIEF.md` §11: the sibling paper that already cites the pooled record.
- Memory lane `instruments-and-inference`: the notes on the correlated hat and on the negative variance.

## Plan

1. Reproduce the committed pooled record from the tree. A difference stops the unit until it has a named cause.
2. Report three estimates for each device over the same nights. They are the pooled hat, the median across nights, and the count of nights with a negative variance.
3. Give each sigma a bootstrap interval that resamples nights, not seconds.
4. Keep the reference check apart. The H10 is the reference for the O2Ring corner only. The H10 and Verity numbers thus stay labelled as not validated.
5. State the window length with each sigma, because the paper showed that sigma moves with it.

## Result of the first run (2026-12-05, 127 nights, 2 268 258 pooled seconds)

| device | pooled sigma, bpm | interval | median across nights | interval | nights with a positive variance |
|---|---|---|---|---|---|
| H10 | 1.288 | 1.054 to 1.515 | 0.722 | 0.643 to 0.853 | 124 of 127 |
| Verity Sense | 1.154 | 1.011 to 1.311 | 0.839 | 0.776 to 0.930 | 126 of 127 |
| O2Ring | 3.347 | 3.251 to 3.453 | 3.280 | 3.189 to 3.398 | 127 of 127 |

No replicate of 2 000 gave a variance at or below zero. The pooled sigma and the median are two estimators, and the H10 values differ by a factor of 1.8.

## Criteria stated before the run

- The pooled record reproduces to the 9 decimal places that it publishes.
- The hat must solve a corner on at least 115 of the 127 nights. If not, the paper publishes no sigma for that device.
- An interval that includes zero means that the paper publishes no sigma for that device.

## Hard lines (public repo)

- The paper publishes aggregates. Add no night date, night id or value of one night.
- Print no radio address and no network address.
- Do not edit another paper. Post a needed change on thread 7.
- Stay under 8 GB of RAM. Run a job of more than 100 s detached with an EXIT sentinel.

## Open questions

- The unweighted hat was not run again on the first 26 nights. The banner says so.
- The paper quotes the pooled hat, because its three sigma come from one night set. The median across nights is the second view.
- The decision verdict prints under `--decision-sample`. The import of `tch-pooled-hat.mjs` answers `--verdict-sample` with the population object.
