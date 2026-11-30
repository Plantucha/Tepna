---
bump: patch
type: changed
---

The pooling paper now binds its produced cells to a committed record, and a
control run says what its earlier produced cells can and cannot claim.

`papers/ppg-quality-gate-pooling.html` carried no `CLAIM` marker and no
`TABLE-PROVENANCE` stamp, so the suite's resolver had nothing to read there. It
is one of the papers residue row
`2026-11-08-twenty-papers-carry-no-claim-marker-and-the-resolver-skips-papers`
grandfathered. Its §3.5 closed by naming this unit: "Binding the produced cells
to a committed verdict artifact is the next step for this paper."

Both arms of `tools/ppi-jitter-vs-ecg.mjs`, the producer the paper names, were
re-run at `6691bf26f` over `/srv/data/tepna-corpus/uploads/Ecg nightly`. A new
§3.7 states the result and binds 16 markers to
`analysis/published-numbers/ppg-quality-gate-pooling-2026-11-30.json`, which
records the tree, the commit, the invocation, both populations, both verdict
objects and every cell it does not bind. The suite compares a marker to that
record by exact equality.

The re-cut does not reproduce §3.5 or §3.6: it reads 1,335 epochs over 19
nights with 227 catastrophic, against their 1,199 over 13 with 61. A control
run separates the cause. The pooling arm at `5a8bfbe5e`, the 2026-11-24 commit,
returns 1,334 epochs, 226 catastrophic and 19 nights on this same tree, with
pooled AUCs within 0.001 of the new run, so six days of producer and DSP
commits moved almost nothing. The tree did not move either: `Ecg nightly` holds
four top-level directories, none with an mtime or ctime later than 2026-09-20,
and both runs walked an identical 1,980 files.

What remains is a provenance gap rather than a refutation. §3.5 and §3.6 both
print their command as `--dir <captures>`, and `docs/CORPUS-LOCATIONS.md` names
several trees, so neither section records which one it read. §3.7 therefore
treats Table 3 and Table 4 as measurements of a tree no longer identifiable,
and restates, corrects and binds no cell of them. Table 1 and Table 2 stay
unbound Draft v2 measurements whose per-epoch table git never held.

Of the two produced arms, the one that read PASS on 2026-11-24 reads FAIL here:
beat coverage now improves the median monotonically where that grid had it
worsening. §3.2's mechanism survives — coverage is last on both analyses — and
§4's method conclusion rests on no cell of any table.

The grandfathered baseline in `tools/paper-claim-marker-baseline.json` shrinks
from 5 papers to 4.
