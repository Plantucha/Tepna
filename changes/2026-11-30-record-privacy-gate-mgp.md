---
bump: minor
type: added
---
A gate now reads the half of a published-number record that no gate read.

The owner ruled on 2026-09-24 that per-night values stay off the public repo. A night in this corpus is one of the owner's own sleep recordings. Two producers already hold the compliant shape. `tools/sigma-corpus-headless.mjs` publishes counts beside a population digest, and `tools/tch-reference-record.mjs` scans its own written bytes and refuses to write a per-night row.

PR #6314 measured why a habit is not enough. A record satisfied every `CLAIM` pointer with pooled figures. It passed `npm run check` at 73 of 73 steps. It passed CI at 27 green. It still published 98 dated per-night rows, because the rows sat under `result`, and no gate reads `result`.

The claims are the half a reader checks. `result` is the half a producer pastes.

`tools/record-privacy.mjs` reads every record in `analysis/published-numbers/`. It runs three detectors, one for each spelling the two known records carry.

- A `YYYYMMDD_HHMMSS` capture stamp, in a value or in a key. That stamp names one recording of one night.
- An array of two or more objects keyed by a non-numeric `night`. A numeric `nights` is a count, and it stays clean.
- Two or more sibling keys that end in a date. One dated key is the record's own stamp, so this detector needs two siblings.

Two records on main carry a finding today, so the gate ships as a ratchet. `tools/record-privacy-baseline.json` names them both, and that set may only shrink. A key whose record no longer carries a finding reds as stale. An entry that omits any declared field reds too. So nobody can quiet the gate by adding to it.

A baselined record is not a clean record, and the tool never says it is. It reports each one as held, and the verdict counts it in `excluded` rather than in `checked`.

Each baseline entry states its own remedy, and this change takes the first one. `acc-resp-cohort-2026-09-22.json` published 14 rows, each keyed by its capture stamp, under `result.perNight`. Every marker that reads it reads a pooled `claims/*` key instead, so the rows bound nothing a reader checks.

That record now carries counts, two pooled medians, the verdict mix and a night-set digest. The run carries a date and nobody can re-cut it, so this change pools the rows in place, and the record says so. `tools/resp-acc-headless.mjs` writes the pooled shape from now on. All 7 markers in `papers/acc-respiratory-rate.html` still resolve, and no value moved. So the baseline ships naming one record rather than two.

`pat-matchrate-strict-2026-09-21.json` is the hard one. Its dated keys ARE the data. 18 markers in a published brief resolve against them, and that brief prints each night date in its own table. So the record is a copy and the brief is the exposure. The remedy is an editorial change that no code PR may take unasked.
