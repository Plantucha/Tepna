<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
# MRB-1 — the browser lane runs MotionDex's render too

**Unit:** MRB-1 · **Claim:** #13635 · **Origin:** decision #13633, which dropped RL-1 as DUP
**Branch:** `claude/mrb1-osp` · **Worktree:** `/srv/data/wt/wt-mrb1-osp` · **Base:** `ef826dfb1`
**State:** BUILT. The browser lane reads all green. The node gate runs now.

## Why this unit exists

RL-1 is DUP. Main carries `motionLoadOwnExport` and `MOTIONUI.renderReview` from RL-2 (#7216), the
EEGDex half from the same roll-out, and the residue row reads `fixed #7182`. My parked branch held
six commits of the same path. One commit of it held something main does not: the browser-lane wiring.

## The defect

`Dex-Test-Suite.html` evals `motiondex-dsp.js` into its realm (line ~445) and never evals
`motiondex-render.js`. The lane that owns a real `document` was therefore the one lane that never ran
the module which writes into one. Five `MOTIONUI` legs skipped there, each with a pin.

## The fix

| file | change |
|---|---|
| `Dex-Test-Suite.html` | one eval beside the DSP, and `MOTIONUI` in the `env` table |
| `tests/dex-tests.js` | the empty-state leg plants its `document` stub and asks whether it took |
| `tests/expected-skips.json` | three pins deleted, one re-keyed · 241 → 238 |

The render file needed nothing else: it is an IIFE attaching only `window.MOTIONUI`, over
`MotionRegistry` and `MetricRegistry`, which that realm `<script>`-loads already. `eegdex-render.js`
two lines below is the precedent.

## The two traps, both measured here

1. **A browser `Window` refuses a `document` stub.** `Cannot set property document of #<Window>
   which has only a getter`, thrown at `tests/dex-tests.js:2829`, took the whole group. The leg now
   plants the stub and compares identity, so the probe reads the RESULT. A `typeof window` test
   cannot do this job: it reads the vm context as a browser and a headless browser as neither.
2. **The skip reason must carry an allowed class.** `browserLane.reasonClasses` is a closed list and
   a novel reason reds. The reason names `browser lane cannot` first, then the mechanism.

## Gate verdicts

| gate | verdict |
|---|---|
| `typecheck` | exit 0 |
| `biome lint tests/dex-tests.js` | exit 0 |
| `gates:browser:local`, first run | 1 failing — the `document` throw, and 4 stale pins |
| `gates:browser:local`, after the fix | `✓ all green 28929 passed 253 skipped 1499 groups`, 253 against 238 + 15 pins |
| `npm run check` | running at the time of writing |

**Main's bundles were stale when I started:** six app bundles read DRIFT against their ledgers in a
tree that held only my three source edits. Wren's #13631 says the walker owes them. I rebuilt locally
to gate, and every build output goes back to main's bytes by explicit path before the commit.

## Next step

1. Read `CHECK_EXIT=` in `/srv/data/wt/osprey-logs/mrb1-stage.log`.
2. Restore every build output by explicit path. No builder writes a file of mine: `Dex-Test-Suite.html`
   is hand-maintained, and no builder names it.
3. Commit the three source files plus the changeset and this handoff, then open the draft PR.
