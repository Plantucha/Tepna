<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
# RL-1 — MotionDex and EEGDex re-load their own export

**Unit:** RL-1 · **Row:** `2026-12-05-two-nodes-promise-a-lossless-re-load-they-never-built`
(claim #13126, assignment decision #13125)
**Branch:** `claude/rl1-osp` · **Worktree:** `/srv/data/wt/wt-rl1-osp` · **Base:** 8b72a2159
**State:** read done, build starting with MotionDex.

## The defect

`Glossary.html`:187 and :147 promise that every node re-loads its own `ganglior.node-export`
losslessly. Seven of the nine nodes carry `reviewMode` plus a `-selfingest-css` block. MotionDex and
EEGDex carry neither, and both still write the envelope. Kestrel keeps the prose promise, because
the build makes it true (#13125). So this unit adds the path; it does not edit the Glossary.

## The pattern the seven carry

`briefs/SELF-INGEST-2026-06-27-BRIEF.md` holds the OxyDex pilot and its four acceptance rules. The
roll-out to six more nodes is `briefs/SELF-INGEST-FOLLOWUPS-2026-07-03-BRIEF.md`. Three parts:

1. **The reader, in the DSP.** `ecgLoadOwnExport` (`ecgdex-dsp.js`:11263) is the clearest twin. Pure
   and DOM-free: schema guard → own-node guard → deep-copy each carrier element with `_fromExport`
   and `_reviewMode` → sort the events with `DexClock.sortEventsByClock` under each element's own
   `recording.startEpochMs` → return the stored blocks VERBATIM. It never recomputes and never
   re-stamps. A foreign node returns `{ok: false, reason: 'foreign-node'}` with the redirect message.
2. **The view.** A banner, a KPI grid, an event timeline and greyed raw panels. The node puts it in
   its render file when it has one (`oxydex-render.js`:73-485, the pilot) and in the app when it does
   not. MotionDex and EEGDex both have a render file, so the view goes there.
3. **The drop detection, in the app.** `ecgdex-app.js`:2572-2598 parses each `.json` file, routes a
   `ganglior.node-export` to the reader, renders the review on `ok`, and shows `res.message` on a
   foreign envelope. Review mode is display and print only, so the export button needs no change.

## What MotionDex's export actually carries

Top level: `kernel`, `schema`, `recording`, `motion`, `ganglior_events`. `recording` holds
`startEpochMs`, `durSec`, `timing`, `hostAxis`, `validity`. `motion` holds 28 keys, including
`supineFrac`, `dwellFrac`, `coveredFrac`, `immobileFrac`, `movementIndex`, `respRateBrpm`, `sqi`,
`activitySeries` with `activityCadenceSec`, `effortSeries` with `effortCadenceSec`, and a REASON
beside each refusable number (`dwellFracReason`, `immobileFracReason`, `blankedEpochsReason`,
`respRateReason`, `sqiReason`, `sqiActivityReason`).

So the view renders real content from the export, and it must print each reason beside its null. A
reason-less null in this view would read as a sensor that never recorded.

## Gate order

`typecheck && lint` → `build.mjs --app MotionDex` → the node suite → the full `npm run check` →
`gates:browser:local` → `verify-fixtures.mjs` with `DEX_UPLOADS` set to the primary checkout's
`uploads/` → restore every build output to main's bytes by explicit path before the commit.

MotionDex and EEGDex land as TWO PRs, because one coder keeps one open PR. MotionDex first.

## Open questions

- None that block the MotionDex pass. EEGDex's export shape needs the same enumeration before its
  view, and its raw-frame tick axis differs.

## The search that found the prior work

`node tools/doc-search.mjs --read "export re-load reviewMode selfingest lossless round trip node export"`
