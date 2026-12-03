---
bump: patch
type: fixed
brief: none
---

A skipped CGM day, a skipped coupling night and an inadmissible subject now carry a count. Tern batch 92 rows F4, F5 and F6, and batch 97 row F1.

**F4.** `splitCgmByDay` dropped a day under its 200-row floor with no record at all. The caller could not count what it never received. `nights-icc-analysis.js` then reported `done · N subjects` over a day population it never named.

The splitter now leaves a record carrying `skipped: 'short-day'`, the rows the day did have, and the floor that excluded it. The record holds no CSV, so no detector can score it. The page counts it as `PERDAY_SKIPPED` and names it beside N. The floor itself does not move, and it stays inclusive at 200 rows.

**F5.** A night with no CGM slice left both arms with no record. The page joined over what survived. Its status line read `SUBJ.length patients · ROWS.length nights`, and those are two populations: `SUBJ` holds the patients with 2 or more nights, and `ROWS` holds every scored night.

The worker now names which half is absent: `no-cgm-stream`, `slice-refused`, `no-night-window` or `no-glucose-mean`. The last two are mine, because the night with no window and the detector with no finite mean were each a silent third path. `NOCT_SKIPPED` counts each reason, and the status line totals them and names each one. The line now states both populations.

**F6.** `nHypo > 0 ? ratio : 0` published a hypo recall of 0 for a null flag count, so an unmeasured count read as a detector that found nothing. A null is absent now and stays out of the recall quantiles, and the table prints an em dash. A measured 0 is still a real recall of 0.

**b97 F1.** The admission test read "all three arms empty", not "admissible". A subject with one occasion entered `SUBJ`, then failed every `minNights` filter, so `nSubjects` read one more than the count every estimate saw. `INADMISSIBLE_SUBJ` counts that subject now, and the status line names the floor it missed. The test covers the two latent arms as well, because the non-circular note publishes their ICC.

Both new counters ride the checkpoints and the export. The page refuses a checkpoint written before they existed, and never reads one as a zero.

63 new assertions pin all four rows and each measured-zero control.

Source: Tern batch 92 rows F4, F5, F6 (board #11803) and batch 97 row F1 (board #11837); Kestrel #11804.
