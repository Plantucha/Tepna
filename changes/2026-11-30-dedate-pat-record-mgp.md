---
bump: patch
type: changed
---
The last record in the per-night privacy baseline leaves it, so the baseline is empty.

`analysis/published-numbers/pat-matchrate-strict-2026-09-21.json` keyed 30 claims and 6 result objects by the capture date of one of the owner's own sleep recordings. The owner ruled on 2026-09-24 that those values stay off the public repo.

Pooling was never the remedy here, because the dated keys ARE the data. 18 `CLAIM` markers in `briefs/PAT-UNDER-PERBLOCK-ALIGNMENT-2026-08-02-BRIEF.md` resolve against those exact keys, and the brief's own section 3 table printed each date in its row label. So the record was a copy, and the brief was the exposure.

The keys now carry ORDINALS in capture order. `beats20260720` reads `beatsNight1`, and `result.nights` runs `night1` to `night6`. Both section 3 tables and the section 3 prose carry the same ordinals. A new note states what an ordinal means, and why the date is absent. All 18 markers resolve and no value moved.

The order is what every claim in that section rests on, and the order survives. The producer still takes the real date through `--night`, and the record says so instead of publishing it.

`tools/record-privacy-baseline.json` is now empty. The ratchet stays: a key that names no record reds, and a key whose record no longer carries a finding reds as stale. That is how this change got caught in the first place, because the key went stale the moment the record was clean.

One caveat, and the PR states it. The rest of the brief still prints the same six dates about 30 times, outside section 3. This change takes the dates out of the machine-readable record and out of the table the markers bind to. It does not clear the brief corpus, and the gate never claimed to read prose.
