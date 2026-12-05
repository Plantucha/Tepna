<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
# PG-4 — PpgDex coverage becomes a time share, and a dead record names the capture

**Unit:** PG-4 (C1 + C7 of Shrike `ABS-ppgdex-dsp.md`) · **Assignment:** Kestrel #11443, Tern batch 53 #11441 · **Claim:** #13026
**Branch:** `claude/pg4-osp` · **Worktree:** `/srv/data/wt/wt-pg4-osp` · **Base:** `5cc020772`
**State:** READ DONE, nothing written yet.

## The defect, in the source's own measurements

C1. `coveragePct` is an ALIAS of `cleanBeatPct` (`ppgdex-dsp.js:8343`), a BEAT share. A span with no
pulse places no beats, so it enters neither numerator nor denominator. A 600 s plant whose last 300 s
sits at the ambient level reads `coveragePct 96` beside its own `flatline 50 % of samples`, and a
wholly blanked 300 s record reads `coveragePct 100` on seven spurious beats.

C7. `correctionRate` divides rejected intervals by `rr.length` (`:7061` on the source's base), so a
record with no usable interval reads 100 % and the low-confidence reason says "heavy correction —
100% of intervals repaired". The true cause is that no pulse arrived.

## The design, and why it is not a judgement call

`dex-contracts.js:84` already defines the field: `coveragePct` — "null = UNMEASURABLE (no envelope),
never a defaulted 100". PpgDex publishes a beat share under a name the contract gives to an envelope
share. The sibling node already does it right: `ecgdex-dsp.js:1332` reads
`coveragePct = activeSec / spanSec * 100` and `:1338` reads
`analyzablePct = cleanBeatPct × min(1, coveragePct / 100)`.

1. Build a record-level envelope share from the census PpgDex already has. A span is
   `{ first, n, value, end, rule }` (`:769`), the per-channel sets ride as `pinnedSpanSets`
   (`:8318`), and the sample count is `r.n`. A sample is UNMEASURED when every optical channel is
   pinned at its FLOOR there, so the quantity is the INTERSECTION of the `end === 'lo'` spans across
   channels, not a per-channel count. Saturation stays out of it: the 2026-09-18 ruling keeps the
   ceiling a measurement at its bound.
2. `coveragePct` = `100 × (n − absentOnEveryChannel) / n`, with its own reason. Null when there is no
   census or no sample count — never the beat share as a fallback.
3. `analyzablePct` = `cleanBeatPct × min(1, coveragePct / 100) × (1 − motionDiscount)`, and each null
   input gives its own named reason (the pattern at `:7718-7755` already does this).
4. C7: when the usable interval population is empty, or the envelope reads 0 %, the low-confidence
   reason names the capture, not the repair arm.

## The order that the gates demand

`typecheck && lint` → `build.mjs --app PpgDex` → `regen-ppgdex-goldens.mjs` → the full `npm run check`
→ `gates:browser:local` → `verify-fixtures.mjs` with `DEX_UPLOADS` set to the primary checkout's `uploads/` →
restore every build output to main's bytes by explicit path before the commit.

`computeHash` moves, so every corpus-backed PpgDex fixture owes a re-verification.

## What the PR body owes

Tern's instruction: it names each consumer of `coveragePct`. The non-test consumers of the PpgDex
field are `ppgdex-dsp.js` itself (the quality block, the signal-quality table, the node-export and
the summary payload), `integrator-dsp.js:690-691` (`quality.coveragePct` then
`recording.coveragePct`), `export-schema.js:191` and `dex-contracts.js:84`. The other nodes' hits are
their own fields, not this one.

## The search that found the prior work

`node tools/doc-search.mjs --read "ppgdex coveragePct analyzablePct beat share envelope coverage absent samples"`
→ board #6971 (Heron's correction on the clean-beat share over an absent beat population) ·
`shrike-outbox/ABS-ppgdex-dsp.md:156-173` (C1 itself) · memory `owner-decisions-p5-pinned-spans`.

## Open questions

- Does the 3-LED consensus need two live channels? The intersection rule above answers "coverage" as
  "at least one channel measured", which is the weaker claim and cannot overstate the loss. If the
  fusion lane wants a two-channel rule, it tightens the share and no consumer shape changes.
