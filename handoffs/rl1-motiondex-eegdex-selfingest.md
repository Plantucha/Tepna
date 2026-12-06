<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
# RL-1 — MotionDex and EEGDex re-load their own export

**Unit:** RL-1 · **Row:** `2026-12-05-two-nodes-promise-a-lossless-re-load-they-never-built`
(claim #13126, assignment decision #13125)
**Branch:** `claude/rl1-osp` · **Worktree:** `/srv/data/wt/wt-rl1-osp` · **Base:** 8b72a2159
**State:** the MotionDex half is BUILT and committed. Head `e699a37fc`, pushed to
`origin/claude/rl1-osp`. No pull request is open yet (rig reboot, Kestrel #13168).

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


## State at the rig reboot (2026-12-05)

**Head `e699a37fc` on `origin/claude/rl1-osp`.** Two commits: the reader plus the view plus the app
route, then the posture-keyed dwell fix with the badge lead. `MotionDex.html` stays uncommitted and
rebuilt (`manifestHash 4bc827c17423`); the ledger `provenance/MotionDex.json` carries that hash.

### Gates, with their verdicts

| gate | verdict |
|---|---|
| `typecheck` | exit 0 |
| `biome ci` whole tree | 0 errors, 157 warnings (the warnings are main's) |
| `node tests/run-tests.mjs -g "RL-1"` | 43 assertions, 2 groups, all green |
| group 15 · MotionDex app mutation-kill | 28 assertions green after the harness learned the new slices |
| group 861 · badge-by-construction | `all badged` |
| `verify:xss-sink --base origin/main` | PASS — 2 sinks, 1 escaped, 1 exempt by the new ALLOW entry |
| full `npm run check` | ran at `e2266fd91`: 1 of 77 red (`test:par`), every finding fixed in `e699a37fc` |
| `gates:browser:local` | started at `e699a37fc`, verdict NOT read before the reboot |

### Next step, in order

1. Re-run `npm run -s gates:browser:local` and read `EXIT=`. The lane needs the rebuilt bundle, so
   run `node tools/build.mjs --app MotionDex` first in a fresh worktree.
2. Re-run the full `npm run check` once, because the second commit landed after the one that ran.
3. `DEX_UPLOADS` set to the primary checkout's `uploads/`, then `node tools/verify-fixtures.mjs`.
4. Restore every build output to main's bytes by explicit path, then open the DRAFT pull request.
   The body needs the `Rule 0:` line, the `Fleet-Session: Osprey` trailer and NO `Residue-fixed:`
   line: the row covers both nodes, so only the EEGDex pull request closes it.
5. Then the EEGDex half, as a second pull request. Its export is a SINGLE carrier, with top-level
   `kernel`, `schema`, `recording`, `sleep`, `quality` and `ganglior_events` (`eegdex-dsp.js`:2648).
   It carries `clock.js` since 2026-11-15, and it reads EDF stamps through `CpapEdf.parseEdfClock`.

### One finding for another unit, measured and NOT mine

`node tools/xss-sink-gate.mjs --full-tree` reads **194 unescaped sinks against a baseline of 199**,
so it reports SHORTFALL. The same 194 reads at `origin/main` in a throwaway worktree, so the fall
predates this branch. A ratchet number moves in a pull request of its own, so
`audits/FULL-TREE-BACKLOG.json` is untouched here.

## State at the wind-down (2026-12-05, 19:50Z)

Head `901cb4bf5` on branch `claude/rl1-osp`, worktree `/srv/data/wt/wt-rl1-osp`.
The branch has diverged from its remote (13 local vs 3 remote) because of the
rebase, so the next push needs `--force-with-lease`.

### Gate state

| gate | verdict | log |
|---|---|---|
| `npm run check` | all 77 steps passed, on `0465d8f72` | `rl1-check2.log` |
| `verify-fixtures.mjs` | exit 0, on `0465d8f72` | `rl1-fixtures3.log` |
| `gates:browser:local` | FAIL on `0465d8f72`, the fix is commit `901cb4bf5` | `rl1-browser3.log` |

The logs are durable, under `/srv/data/wt/osprey-logs/`.

### What the last commit did

`motiondex-render.js` now executes in the browser lane of
`Dex-Test-Suite.html`, beside `motiondex-dsp.js`, and the env literal publishes
`MOTIONUI`. That removed the unpinned skip the gate refused. Two consequences
the gate then named, both handled in the same commit:

1. Three pins in `browserLane.pins` matched no skip. Two legs read pure string
   helpers (`positionPop`, `actigraphyPop`), so they RUN now and their pins are
   deleted. The third leg stubs its realm's `document`, which a browser window
   does not permit, so it probes the property descriptor and skips with the
   EEGDex wording; its pin moves to that new key.
2. The empty-state leg threw `Cannot set property document` before that probe.

### Next steps, in order

1. Re-run `npm run -s gates:browser:local` on `901cb4bf5`. It is the only gate
   that has not seen this commit.
2. Restore every build output to main's bytes by explicit path. The tree still
   holds ~85 rebuilt outputs from the earlier full build, and a dirty tree makes
   `rebase-safe.mjs` refuse.
3. Re-run `npm run -s check` and `verify-fixtures.mjs` on the restored tree.
4. Push with `--force-with-lease`, then open the DRAFT PR from
   `/srv/data/wt/osprey-logs/rl1-pr-body.md`. No `Residue-fixed:` line: the row
   covers both nodes, so only the EEGDex PR closes it.
5. The EEGDex half lands as a SECOND PR, after the first one merges.
