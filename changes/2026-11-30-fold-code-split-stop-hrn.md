---
bump: patch
type: fixed
brief: VIGIL-SELF-SUSTAINED-FOLDING-2026-09-01-BRIEF.md
---

Stop a trio fold when a child did not run the parent's code.

`tools/trio-batch.mjs` loads its code once and then spawns one child per night
from `__filename` ON DISK. A deploy that lands while a long backfill runs
therefore hands every child started after it a different tree, and nothing in
the run said so. The parent had already decided `--skip-existing` against its
own `CODE_DIGEST`, it writes the fold ledger under its own, and in the
split-node path it stamps the night with its own — while another tree computed
the legs. Measured on the capture box 2026-11-30: a 3 h, 57-night fold took a
`tepna-update` 5 min in. That update touched neither the orchestrator nor any of
its 8 closure modules, so the run escaped the split by luck.

The remedy is a refusal. There is no honest way to relabel nights already folded
under a code version the parent never saw. Each child now prints the version it
ran before it does any work, the parent holds it against its own, and the first
mismatch stops the run: the children already running finish and report, no new
night starts, the heap retries do not launch, and the nights nobody looked at are
named. The parent refuses a split night its stamp, which is also what makes the stop
resumable — the same command re-plans exactly those nights and keeps every night
this run did stamp. Exit 3 is the stop, apart from exit 1 for a child failure. A
child that ran nothing and said nothing stays one failed night, as it already
was: it folded nothing, so there is no provenance to stop for.

A version is two facts, because two different things break. `codeDigest` is the
fold's compute closure and moves the numbers a night gets. `selfDigest` is the
orchestrator's own bytes, deliberately outside that closure, and moves no number
— but it rules the planning and the stamp. The stop reports each on its own, so the
operator learns which one moved: `code-split`, `orchestrator-split`, or
`code-version-unknown` when either side states no readable digest. A null digest
never reads as agreement.

The fold verdict now EXCLUDES the nights a stopped run never examined, instead of
counting their zero exports on disk as nights that failed, and goes UNDERPOWERED
rather than PASS over a population it cannot speak for. The fold ledger names
such a night `not-attempted` rather than `exports-missing`, which rides a tally
line telling the operator that no re-fold cures an `input-absent` night — the
opposite of true for a night nobody folded.
