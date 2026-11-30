---
bump: patch
type: changed
---

The CPAP-flow reference paper now binds its reference floor and its drift fit to a committed record, and
the regeneration tool writes that record.

`papers/cpap-flow-reference.html` carried no `CLAIM` marker and no `TABLE-PROVENANCE` stamp, so the
suite's resolver had nothing to read there. It is one of the papers residue row
`2026-11-08-twenty-papers-carry-no-claim-marker-and-the-resolver-skips-papers` holds, and the baseline of
`tools/paper-claim-marker-baseline.json` drops it: 3 grandfathered papers become 2.

`tools/resp-acc-headless.mjs` drives the paper's own analysis page headlessly, and it wrote a record for
the companion accelerometer paper only. The two numbers this paper publishes reached the cohort manifest
as PROSE, in the page's own `#refSummary` and `#driftSummary` sentences, which a `CLAIM` pointer cannot
read. The tool now writes a second record, `analysis/published-numbers/cpap-flow-reference-<day>.json`:

- The self-noise numbers come from the rendered table. The tool recomputes the median and checks it
  against the page's own summary sentence, and a disagreement withholds the number and states why.
- The drift numbers exist only in the summary sentence, so a strict regex reads them. No match writes
  `null` for every drift number plus the page's own words, because a corpus with too few locks is an
  absence and not a zero.
- A `--figures` directory outside the checkout now prints as an absolute path. It read as
  `../../../tmp/...`, which is a path relative to a tree the reader does not have.

Section 3.1 agrees to the digit over a wider night set: the run judges 49 nights where the section states
26, and the median self-noise is 0.74 br/min over a range of 0.56 to 1.19, which are the three values the
section states. The added block says that equality is agreement and not identity, because the two
populations differ.

Section 3.2 does not reproduce. The committed run fits 0.839 s/day at a residual SD of 6.52 s (max 18.19
s) over 19 locked nights, so the slope now has three published values over three runs: +0.589 s/day from
the original harness, +0.791 s/day from the 2026-09-22 re-derivation, and 0.839 s/day here. The added
block states all three and corrects none of them. Each run fits its own lock set, and only the last one is
committed.

The record publishes POOLED figures only. The owner ruled on 2026-09-24 that per-night values stay off
the public repo. A night here is one of the owner's own sleep recordings, and the first draft of this
record keyed 49 self-noise rows and 49 clock rows by capture stamp. So a dated per-night row would have
landed in a public artifact. `tools/sigma-corpus-headless.mjs` and `tools/tch-reference-record.mjs`
already hold the compliant shape, and the record now follows it: counts, pooled figures, and a
`sha256[0:12]` digest over the sorted night labels that pins the population and names no night. The
paper itself renders no per-night table, so the pooled record withholds nothing a reader had.

The recorded invocation now names the served URL. The tool's default port carries the box's doc-search
service, which answers a page request with 404, so a run against the default dies at the file input after
a 30 s timeout. A record that omits the port does not reproduce.
