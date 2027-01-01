<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->

# Contributing to Tepna (the -Dex suite)

Welcome. This is the **one page that gets you oriented** — read it before the briefs.
There are many `*-BRIEF.md` / `*-README.md` files in this repo (all indexed in `DOCS-INDEX.md`); they are *deep dives*, not
the on-ramp. This file plus the **[visual architecture map](wiring/How%20It's%20Wired%20-%20Architecture.html)**
and the **[wiring guides](wiring/How%20It's%20Wired%20-%20the%20Dex%20Suite.html)** are the on-ramp.

> `CLAUDE.md` is the constitution — it wins on any conflict, especially **the Clock Contract**
> and **the two gates**. This file is the friendly summary of it.

---

## 1. What Tepna is, in 60 seconds

A **browser-native, 100%-local** physiological-analysis instrument framework (**Tepna** — the product
brand; **Ganglior** is the FROZEN event-bus codename, distinct from the brand). A fleet of
single-signal analyzers (the **-Dex** nodes) plus a shared event bus (**Ganglior**) and a
fusion layer (**the Integrator**). Read end-to-end it is a **reflex arc**:

```
   receptors          relay              integration          insight
   ──────────         ───────            ────────────         ─────────
   the -Dex     ─▶    Ganglior     ─▶    the Integrator  ─▶   autonomic insight
   nodes              event bus          fusion layer         (the read-out)

   OxyDex   · blood oxygen          (O2Ring)
   ECGDex   · heart electrical      (Polar H10 `*_ECG.txt`)
   PulseDex · beat-to-beat RR       (Polar H10 `*_RR.txt`)
   PpgDex   · raw wrist PPG         (Polar Verity Sense `*_PPG.txt`)
   HRVDex   · daily HRV summary     (Welltory)
   GlucoDex · continuous glucose    (CGM)
   CPAPDex  · CPAP therapy          (ResMed AirSense)
```

Each node **senses one signal** and emits events onto Ganglior. The Integrator **fuses** them.
Nodes never talk to each other directly — only through the export contract.

> The **gate-backed roster** (each node's signal · device source · files) lives in **`ORIENTATION.md`** —
> the single source of truth; the diagram above is the 60-second view, not an authority to fork.

**Three advantages we protect above all** (in priority order): **reproducibility** (a bundled
`Foo.html` is a frozen, hash-verifiable instrument), **portability** (one file, no install, no
server, runs from `file://`), **auditability** (provenance + tests trace every number). A change
that improves "cleanliness" but weakens these is the wrong change.

---

## 2. The three layers (the whole mental model)

Every file belongs to exactly **one** layer with **one** job. Dependencies point **downhill only**.

| Layer | What it does | Rule | Files |
|---|---|---|---|
| **CORE** | shared, frozen-ish truth | no device-specific knowledge, ever | `kernel-constants.js` · `metric-registry.js` · `crossnight-envelope.js` · `ganglior-provenance.js` |
| **DSP** | one node's signal math | no UI, no DOM, no `localStorage` | `<node>-dsp.js` (+ `-morph` / `-edf` / `-profile`) |
| **UI** | rendering & input | **no signal logic** — ask DSP for the number | `<node>-render.js` · `<node>-app.js` · `<Node>.src.html` |

```
            ┌─────────── CORE ───────────┐   ← depends on nothing
            │ kernel · metric-registry · │
            │ envelope · provenance      │
            └──────────────┬─────────────┘
                  ▲         │ uses        ▲
        uses      │         │             │ uses
   ┌────────────────────┐   │   ┌────────────────────┐
   │   DSP (per node)   │───┘   │  Integrator fusion │  consumes node EXPORTS,
   │  pure signal math  │       │  (cross-node)      │  never node internals
   └─────────┬──────────┘       └────────────────────┘
             ▲ calls
   ┌────────────────────┐
   │   UI (per node)    │   depends on its DSP + CORE; never on another node
   └────────────────────┘
```

**The one test that settles every "where does this go?" argument:**
*If I deleted this line, would a **number** change, or only its **appearance**?* Number → DSP.
Appearance → UI. Identical regardless of which signal the node measures → CORE.

---

## 3. How a node is built (and the golden build rule)

`tools/build.mjs` assembles each app from the external `*.js` files that `<Node>.src.html` references,
then **bundles** them into a standalone `<Node>.html`.

> ### ⛔ Edit the `*.js` + `<Node>.src.html`. **Never** edit the bundled `<Node>.html`. Re-bundle after changes.
> The bundle is generated output. Hand-editing it is lost on the next re-bundle and breaks provenance.

The bundle's **`manifestHash`** (SHA-256[0:12] of a projection of its owned plain-inline
`data-inline-src` assets — the inlined executed JS/CSS, no gzip/UUID; see `CLAUDE.md` §🔏 GATE A for
the exact algorithm) is the instrument's code fingerprint. **Any** code
change shifts it; an inert re-bundle of identical source does not. (`buildHash` is **retired** — no gate
reads it; see gate #2.) After a code change, update `BUILD-MANIFEST.json` and regenerate any committed
fixture whose output the change moved.

> ### ⚠️ A DSP change owns **three** builders, not one
> `tools/build.mjs` re-bundles the apps — but two other builders inline the same sources, and both are
> **separately CI-gated**:
>
> | Builder | What it re-generates | Its guard |
> |---|---|---|
> | `node tools/build.mjs --all` | the 10 owned bundles | `build:check` — in `npm run check` |
> | `node tools/build-analysis.mjs` | the analysis pages — they inline the DSPs into **worker blobs** | `verify:analysis` — in `npm run check` |
> | `node tools/build-docs.mjs` | the served `docs/` deploy snapshot (copies the bundles) | `verify:docs` — in `npm run check` |
>
> **`npm run check` now covers all three** (updated 2026-08-03 — it previously stopped at `build:check`,
> and this paragraph still said so long after `verify:analysis` + `verify:docs` were added to the script).
> So **run `npm run check`**, not a hand-picked subset: it is the same set `tests.yml` gates on, and it is
> the only invocation that cannot silently omit a builder.
>
> A forgotten builder is a red CI you find *after* pushing, and it does **not** look like a builder
> problem — every test shard passes and only the `static` job fails, so it reads as a test failure. Missed
> twice in one audit's execution (`build-docs` → #450 red, then `build-analysis`;
> DEEP-AUDIT-III-FOLLOWUPS §2.5), and again on **#797** (2026-08-03) by someone running `build.mjs --check`
> + the suite + GATE A/B individually instead of the aggregate — all green locally, `STALE (7)` in CI.
>
> ⚠️ After `tools/build-docs.mjs`, **stage from `git status`**, not from the `git add …` line it prints.
> Observed on #797: it printed nine paths of which **zero** had changed, and omitted the **seven
> `docs/*.html` it had just rewritten**.
>
> ### 🔴 COPY THE COMMAND OUT OF THE WORKFLOW — do not approximate it
>
> The rule above is one instance of a general one, and the general one keeps costing round trips: **a
> locally weaker command than CI's reports green and tells you nothing.** It never looks like a mistake,
> because the thing you ran did pass. Three instances in a single session (2026-08-11):
>
> | ran locally | CI actually runs | what the weaker one missed |
> |---|---|---|
> | ~~`npm run lint`~~ **(FIXED 2026-08-15)** | `biome ci` | formatting — `lint` did not check it, so a clean-locally file reds CI. **`npm run lint` IS `biome ci` now**; the old lint-only form survives as `npm run lint:only`. Row kept because the *shape* is the lesson, not the instance |
> | `pytest` (capture-host) | `pytest --cov …` | coverage entirely; the suite passes far below the gate |
> | `pytest --cov` | `pytest --cov --cov-branch --cov-fail-under=100` | partial BRANCHES, and nothing enforced — reported `EXIT=0` at the same 99 % CI failed on |
>
> ⚠️ **AND THE SAME COMMAND CAN STILL LIE, BECAUSE OF THE MACHINE.** The rows above are about running a
> *weaker* command. This is the sibling: identical command, identical flags, different answer. Measured
> 2026-08-14 on `capture-host` — `pytest --cov --cov-branch --cov-fail-under=100` read **100.00 %**
> locally and **99.99 %** in CI, every test green in both. The uncovered branch was a
> "helper is safely owned" path that only executes when `/usr/local/lib/tepna` exists and is populated;
> this dev box had been used as a capture host, CI has no such directory, so the real scan walked that
> branch here and never there. The same directory being present-but-EMPTY earlier the same day made a
> deploy check behave differently again.
>
> A green local gate is evidence about **this machine**. If you have ever run the capture-host installer
> locally, treat a local 100 % as the weaker claim and let CI have the last word — and when CI reds on
> coverage while every test passes, look for an environment-dependent branch before looking for a bug.
>
> The last two are the same file, hours apart. So: **read the command out of `.github/workflows/*.yml`
> and run that string**, rather than the shorter one you remember. For the JS side that is
> `npm run check`; for `capture-host/` it is the full `pytest -q --cov --cov-branch
> --cov-report=term-missing --cov-fail-under=100`.
>
> ⚠️ **A THIRD SIBLING, AND IN A WORKTREE IT IS THE LIKELY ONE: the right command, REFUSED.**
> `capture-host/check.sh` prefers `.venv/bin/python` and falls back to bare `python3`. A fresh
> `git worktree` has no `.venv`, and a system interpreter without `pytest-cov` does not run the suite
> uncovered — it **rejects the flags outright**: `error: unrecognized arguments: --cov --cov-branch
> --cov-fail-under=100`, exit 4. Measured 2026-09-27 on `claude/qc-session-seam-hrn`. It reads as a code
> failure, and the coverage floor was never evaluated at all — the same class as the rows above, except
> that here **nothing** was measured rather than something weaker. So from a worktree, hand it the
> interpreter that has the dev requirements:
>
> ```sh
> PYTHON=/path/to/primary/checkout/capture-host/.venv/bin/python ./check.sh
> ```
>
> The tell is `exit 4` and no `TOTAL` row — and a pytest line with no `TOTAL` row did not evaluate the
> floor at all (CLAUDE.md §🐍).

---

## 4. The two gates — run after **every** change

These make the contracts real — treat a red as a **blocker**, not a nitpick. The FULL rules — what each
gate checks, the on-demand render-coverage flow, the `manifestHash` + fixture-provenance triple, and why
"a green CI is NOT the full gate" (the real-recording equivalence legs read gitignored `uploads/`, so they
SKIP unless you point `DEX_UPLOADS=<path>` at a real corpus) — live in **`CLAUDE.md` §🧪 (behavior) and §🔏
(provenance)**, the single source. This is the operational summary.

1. **Behavior — `Dex-Test-Suite.html?full`** (CI mirror: `node tests/run-tests.mjs`, same
   `tests/dex-tests.js`). Render-coverage is on-demand: a bare open is the amber headless FLOOR, not a pass —
   open `?full` (or click **▶**), wait for the group count to stop climbing, then read the `#summary` pill;
   only `✓ all green` (`window.__rcState==='done'`) passes. **Run it in ONE tab at a time** — the rigs boot
   real bundles in a shared hidden `<iframe>` on fixed budgets, so two concurrent runs contend and can throw
   a transient red. Run after any `*-dsp.js` / `*-cross.js` / `*-app.js` edit and after re-bundling.
2. **Provenance — `verify-provenance.html`** (CI mirror: `node tests/verify-manifest.mjs`). Run after
   re-bundling any `Foo.html`: **GATE A** pins each bundle's `manifestHash` to `BUILD-MANIFEST.json`;
   **GATE B** audits each `FIXTURE-PROVENANCE.json` known-answer triple `hash(input) + manifestHash →
   hash(output)`. A code change that moves an export → **regenerate that fixture** (re-run + re-export, never
   hand-edit). Confirm `window.__provenanceOK`. No gate reads `buildHash` any more.

**Scoped runs** are a dev convenience, NEVER the gate: all three surfaces take the same
`group=` / `--group` / `bundle=` / `--bundle` filter, and `node tests/check-dex.mjs <dex>` runs both scoped
lanes for one node. A filtered run marks itself LOUDLY (`⦷ FILTERED … not the full gate`); the canonical merge
gate is always the UNFILTERED run. The full scoping + read-only reconcile details are in `CLAUDE.md` §🧪/§🔏.

**The shared assertions in `tests/dex-tests.js` ARE the public contract.** If you intentionally change
a function signature or return shape, **keep back-compat** (add new params LAST + optional; expose new
data via a NEW field/method) — don't edit an assertion to hide a break. If a doc and the code-shipped
registry disagree, **fix the doc**, not the registry.

### 4.1 Two ways a green local run still fails CI

Both cost a real PR each (`MULTINIGHT-CORPUS-FINDINGS-FOLLOWUPS` §4), so they belong here and not only
in a brief.

- **`--ours` on `provenance/*.json` during a rebase is a GATE-B trap.** Resolving a rebase conflict by
  taking upstream is right for a *bundle* — a tool generates that file, so you re-run `build.mjs` afterwards
  and the bytes become correct by construction. It is **wrong for the ledger**: the fragment then records
  the *previous* PR's `outputHash` while the committed export holds yours. GATE B does catch it
  (`1513466c0031193c ≠ recorded a290a0461e828ad6`) — but only after you have stopped looking.
  **After any rebase that touches `provenance/<App>.json`, re-run that node's
  `tools/regen-<node>-goldens.mjs` before trusting the gate.** Same rule one level up: a conflicted
  bundle is **rebuilt**, never hand-merged.
- **`npm run check` includes `typecheck`; the suite does not.** A change can pass every assertion, both
  build gates and the provenance gate locally, then fail CI on `tsc`. **Running the suite is not running
  the gate.** (Also: `.filter(Boolean)` does not narrow in TS's JS mode — cast the whole chain, not the
  source array.)

Two more from the same list, cheap to forget:

- **Same-app work units serialize even in separate worktrees.** A worktree isolates the *tree*, not
  `provenance/<App>.json` or `Foo.html`. Two units that both re-bundle OxyDex still need the second to
  rebase and re-run `build.mjs --app OxyDex` before its gates mean anything (`CLAUDE.md` §👥.3).
- **Every new invariant group deserves a mutation check.** Revert the fix, confirm the new assertions
  actually red, restore. A group that would have passed against the *old* code is worse than no group —
  it reports coverage that does not exist. Five minutes, and it has caught a hollow gate more than once.

---
## 4.5 Dev commands — the `npm run` spine

The root **`package.json`** is a **dev-tooling manifest only** — `private`, unpublished, declares
**no runtime dependencies**, ships nothing, nothing fetches it at runtime (the 100%-local /
offline / single-file invariant is untouched, same contract as `tsconfig.json`). It is the single
command surface that unifies the build tooling and the gate runners; the CI workflows call these same
scripts, so a command lives in exactly one place. The pure-Node scripts need no `npm install`, and `tsc`/ESLint self-install via `npx -y` on demand. The **one** pinned devDependency is
**Biome** (`@biomejs/biome`, the formatter — see the §B2 on-touch rule below); it installs via
`npm ci` from the committed lockfile. It ships nothing and nothing fetches it at runtime — the
100%-local invariant is untouched, exactly as `tsc` is.

| Command | Runs | When |
|---|---|---|
| `npm run check` | typecheck → lint → test → build-core → build:check → verify:manifest | the full Node-lane floor — run before you call it done |
| `npm test` | `node tests/run-tests.mjs` | after any `*-dsp.js` / `*-cross.js` / `*-app.js` change |
| `npm run typecheck` | `tsc --noEmit --checkJs` (pinned) | after touching a `tsconfig`-scoped module |
| `npm run lint` | Biome `ci` over `*.js`/`*.mjs` — **format + the control-flow / dead-code floor**, check-only | the lint gate, and what `npm run check` chains. **Changed 2026-08-15**: it was `biome lint` (no format), so a file could pass here and red the required `biome` check. Whole-tree, because `--changed` misses a new file both untracked *and* staged |
| `npm run lint:only` | Biome `lint` alone — no format | the retired behaviour, kept for isolating a lint error from a format one |
| `npm run format` | Biome `format --write` (pass paths) | **on-touch only** — a NET-NEW file, or the one file you are already re-bundling (never the tree; see §B2 below) |
| `npm run format:changed` | Biome `ci --changed` over changed `*.js`/`*.mjs` — format **+ lint floor** (check-only) | what CI (`format.yml`) enforces — validate before pushing |
| `npm run build` / `build:app -- <Name>` / `build:check` | `tools/build.mjs --all` / `--app` / `--check` | re-bundle owned bundles / drift guard |
| `npm run verify:manifest` | `tests/verify-manifest.mjs` | provenance GATE A after a re-bundle |
| `npm run release` / `release:dry` | `tools/release.mjs` | cut a release from a green tree |
| **`npm run release:full`** / `release:status` | `tools/release.mjs --full` → `tools/release-land.mjs` | **the whole release, unattended**: stamp → build → docs → `npm run check` → PR → merge → tag → GitHub Release → cleanup (detached; `--status` shows the step) |
| `npm run rebase` | `tools/rebase-safe.mjs` — fetch → rebase onto `origin/main` → auto-resolve **generated** conflicts → rebuild every generated tree → report what to amend | **before every push.** `main` moves during review and the two orchestrator bundles are re-bundled by ANY inlined-module change, so PRs sharing no source still collide. It STOPS on a SOURCE conflict instead of picking a side — `git checkout <ref> -- <source>` reverts work silently and is hook-denied (CLAUDE.md §2c) |

> The `npm run` names are a convenience layer, **not** a new gate. The canonical gates are still
> `Dex-Test-Suite.html?full` (behavior) and `verify-provenance.html` (provenance); the browser reads
> are authoritative here when there is no Node host (§4 above). Never add a shipped dependency to
> `package.json` — it declares dev tooling only.

### §B2 — the formatter is on-touch only, NEVER big-bang (read before you run Biome)

Biome (`biome.json`, tuned to the house 2-space / single-quote / semicolon style, `lineWidth: 200`) is a
**formatter + the house lint floor** (`assist`/import-sort stays off). Its `linter.rules` are the control-flow /
dead-code floor (`noUnreachable`, `noDuplicateObjectKeys`, `noFallthroughSwitchClause`, `useIsNan`,
`noUnusedVariables`, `noDoubleEquals`, …) — tuned so the **current tree is 0 errors** (`noAssignInExpressions` is
`warn` because the old ESLint `no-cond-assign: except-parens` has no Biome equivalent, and `noDoubleEquals`
ignores the `!= null` idiom the code relies on). Warnings are advisory (they never fail the gate).

> **`files.maxSize` is set to 4 MiB, and that is load-bearing.** Biome REFUSES any file above the cap,
> reports the refusal as a *warning*, and exits **0** — so an over-size file reads as checked while
> being skipped entirely. `tests/dex-tests.js` crossed the 1 MiB default long ago and reached 2.28 MiB,
> which meant the sole lint+format gate had been green on the repo's largest and most-edited file
> without opening it (`Checked 0 files in 2ms.`, exit 0). Since CI is `biome ci --changed` and that
> file is touched by nearly every PR, the blind spot was hit constantly. The cap is now explicit, and
> the `tooling · biome · coverage` suite group reds the day any includable file crosses it — so the
> next time this file outgrows the limit you get a failure, not silence.

> **Biome now owns lint (Phase 3 DONE).** ESLint was fully **retired** once Biome's floor proved parity in CI —
> `.eslintrc.json`, the `npx eslint` script, and the `lint.yml` workflow are all gone; `npm run lint` runs Biome.
> One pinned tool does format + lint; `format.yml`'s `biome ci --changed` is the sole lint gate.

> **Always invoke Biome PINNED.** Use the `npm run` scripts (they resolve `@biomejs/biome 2.5.3` from
> the committed lockfile) or, if you must call it directly, `npx --yes @biomejs/biome@2.5.3`. A bare
> `npx biome` fetches whatever npm resolves at that moment: it once read **clean locally while CI failed
> on the same file** (DEEP-AUDIT-III-FOLLOWUPS §2.6). An unpinned lint is not a lint.

The one rule that governs *when* you may apply the **formatter** (the lint floor is check-only, no `--write`):

- **CI is `--changed` and CHECK-ONLY.** `format.yml` runs `biome ci --changed` — it validates the format
  of the `*.js`/`*.mjs` a PR touched and **never `--write`s**. The untouched legacy tree is never
  checked, so the gate is green from day one and only enforces format on what's new or touched.
- **Why never a repo-wide `biome format --write`:** reflowing a **shipped** `*.js` changes its bytes,
  which on re-bundle moves that app's `manifestHash` and forces a full **fixture re-record** (`CLAUDE.md`
  §🔏) — for *identical behavior*. A "format everything" commit would flip **every** provenance fixture
  across all 8 bundles for zero functional change. So **do not** run `npm run format` over the tree.
- **The only two times you `--write` a file:** (a) a **net-new** file, before its first commit — it's
  Biome-clean by construction; (b) a shipped file you are **already re-bundling** for a behavioral
  change — fold `npm run format <thatfile>` into that re-bundle so the whitespace rides a `manifestHash`
  move + fixture re-record you were paying anyway. This is `OWN-THE-BUILD` Part C's "one file at a time,
  the next time you're already in it," applied to whitespace.

---

## 5. Common tasks — exact files + which gate

| I want to… | Touch | Then run |
|---|---|---|
| **Tweak a metric's label / tier / evidence grade** | `<node>-registry.js` (the one source of truth) | Suite |
| **Change how a metric is computed** | `<node>-dsp.js` only (never recompute in render) | Suite |
| **Restyle / re-layout** | `<node>-render.js` or the `.src.html` `<style>` | Suite, then re-bundle → Provenance |
| **Add a metric** | `<node>-dsp.js` (math) + `<node>-registry.js` (depth+evidence+cite) + envelope `_DEFS`; **then badge it on EVERY surface it appears — corner or inline (🔴 coverage mandate, `CLAUDE.md`)** | Suite |
| **Add a whole node** | follow the [LEXICON recipe](docs/LEXICON.md) §4 — pick stem → `Dex` → registry → emit on Ganglior → inherit the Clock Contract | Suite + Provenance |
| **Fix a DSP bug** | `<node>-dsp.js`; if the harness needs something DSP doesn't expose, adapt in the **harness layer**, not the shipped DSP | Suite |
| **Finish a work-unit (record what changed)** | drop a changeset in `changes/` ([`changes/README.md`](changes/README.md)) — `bump` + `type` + `brief`; your LAST action | Suite (`release-ledger`) |
| **Write up a finding** | a tool in [Experiments](wiring/How%20It's%20Wired%20-%20Experiments.html); then a paper under `papers/` (cite the live tool) | — |

After **any** of the above: re-bundle the affected app and re-run the gates before you call it done.

---

## 5.5 Running a production DSP off the main thread (the Web-Worker shim)

A proven, reusable pattern (TRIO-METHODS-REUSE §Do 1; in production in `sensor-trio-worker.js`): run
the **real, gate-tested** `*-dsp.js` detectors inside a Web Worker so a heavy batch (Monte-Carlo,
cohort, folder ingest) neither freezes the tab nor blocks the UI — and you get the *same* validated
numbers the app + papers use, not a hand-rolled approximation. The DSP-purity rule (§2 / Architecture
§1 — no DOM, no `localStorage`) is exactly what makes this possible.

The one gotcha: each `*-dsp.js` is an IIFE that references `window` **at load time**, and a worker has
no `window`. Shim it to `self` **before** `importScripts`, and honor the co-load order
(`kernel-constants.js` → `clock.js` → the DSPs, so `DexKernel` and `DexClock.parseTimestamp` exist
when the DSP wrappers evaluate):

```js
'use strict';
// window→self shim: the production DSP IIFE wrapper references `window` at load; a worker has none.
if (typeof window === 'undefined') { self.window = self; }
try {
  importScripts('kernel-constants.js', 'clock.js', 'ppgdex-dsp.js', 'ecgdex-dsp.js');
} catch (e) { /* fall back to a compact in-worker detector if a module can't load */ }

// Feature-detect before use — never assume the import succeeded:
const HAVE_ECGDSP = typeof ECGDSP !== 'undefined'
  && typeof ECGDSP.parseECG === 'function'
  && typeof ECGDSP.detectPeaks === 'function';
```

Then drive `PPGDSP` (3-LED consensus → `buildPPI` → Malik `correctRR`) / `ECGDSP` (Pan–Tompkins
`parseECG → bandpass → detectPeaks`) fully headless. **Apply it to** any tool wanting the real
detectors off the main thread — `ECG Splitter` batch mode, cohort runners, OverDex / Data Unifier
folder ingest, future node-analysis tools. Companion patterns from the same experiment (folder-ingest
night pairing, byte-weighted parallel ETA) live in the brief.

---

## 6. Non-negotiables (skim, then internalize)

- **Stage your commits by EXPLICIT PATH — never `git add -A` / `git add .` / `git commit -a`.**
  **Several agents/sessions** routinely work this repo **at once**, so the working tree is *not*
  yours alone: a blanket add sweeps up whatever a concurrent session happens to have in flight and
  publishes it under **your** commit message. It has already happened — `cabd7f7`
  ("fix(ppgdex): arbitrate the PPI spine…") also carries an unrelated CPAP corpus brief, its
  `DOCS-INDEX.md` row, and a `tests/docs-ledger-list.txt` regen, because a blanket add ran while
  another session had them staged-in-tree. Nothing was lost, but the history now misattributes two
  independent work-units to one commit. So: `git add <the exact files you touched>`, and
  `git status` before every commit to see what else is in the tree. If files you don't recognize
  appear, **leave them** — they belong to someone else's work-unit.
  Corollary: never `git checkout .` / `git stash` / `git reset --hard` a dirty tree you didn't dirty.
- **The Clock Contract** (`CLAUDE.md`). Store time as floating wall-clock `tMs = Date.UTC(...)` and
  read it back **only** with `getUTC*`. Parse vendor stamps by **regex**, never `new Date(str)`. An
  absent timestamp is **`null`, never `now()`** — and an out-of-range component is `null` too, because
  `Date.UTC` silently *rolls* it onto a plausible wrong instant. `parseTimestamp` is **single-sourced in
  `clock.js`** (`DexClock`, inlined into every bundle) since A5; ppgdex/glucodex/cpapdex keep
  **deliberate** node-local variants. Don't force those onto `DexClock`, and don't reintroduce a mirror.
- **Honesty is architectural.** Every metric carries an **evidence grade** (`measured ◉ → validated ●
  → emerging ◐ → experimental ○ → heuristic ◌`), **and that badge MUST be visible on every surface the
  metric appears** — KPI, card, hero/headline number, chart series, table & chip — pinned
  **bottom-right of the card** (`.ev-corner`) or **inline before the label** in crowded text. An
  unbadged surfaced number is a bug (see the 🔴 coverage mandate in `CLAUDE.md` / `dex-badges.css`). A
  raw reading and a population projection must never look alike. **Confidence ≠ quality** —
  `effConf = conf × (sqi ?? 1)`; never collapse them.
- **Nodes never import each other.** Cross-signal work happens only through the `ganglior.node-export`
  contract, consumed by the Integrator.
- **A migrated node's headless `compute()` path must be SELF-CONTAINED** (SIGNAL-ADAPTER-FOLLOWUPS-IV §4).
  The Data Unifier / OverDex / test suite co-load the namespaced DSPs (`pulsedex`/`oxydex`/`hrvdex-dsp.js`)
  in ONE realm — they do **not** load each node's render/profile siblings. So a DSP's `compute()` pipeline
  may reference ONLY: itself, `kernel-constants.js`, and its own `*-util.js` (e.g. OxyDex co-loads
  `oxydex-util.js`). Any reach-in to a render/profile sibling (e.g. `upVO2category` from
  `oxydex-profile.js`) **must be `typeof`-guarded** (`typeof upVO2category === 'function' ? … : null`) so
  the headless path can't throw — an unguarded reach-in throws on real files but passes a short synthetic
  floor (this is exactly how the latent OxyDex `upVO2category`/`computeCeilingBaselineArr` gap hid until
  §3). The Phase-9 `compute() ≡ committed export` equivalence gate + the ≥1 h floor in the suite catch it.
- **Record every work-unit as a changeset.** Your LAST repo action is to drop a `changes/*.md`
  (`bump`/`type`/`brief` — `changes/README.md`). **Never hand-pick a version;** `tools/release.mjs`
  computes it at release time from the pending changesets, so parallel coders never collide on a
  number. The `release-ledger` gate reds if code moved with no changeset.
- **Cutting the release is ONE command: `node tools/release.mjs --full`** (≥25 pending changesets or
  weekly, owner ruling 2026-09-07). It launches `tools/release-land.mjs` detached and returns; the chain
  (stamp · `build.mjs --all` · `build-docs` · `npm run check` · explicit-path stage · PR · wait for the
  merge · tag at the MERGE sha · **GitHub Release object** · `wt-done`) runs 45–90 min and records
  every step in a state file — `node tools/release-land.mjs --status` reads it, `--resume` continues
  after a fix. Nothing in that list is done by hand any more: on v2.10.0 four of the hand steps went
  wrong (a bare `build.mjs` builds nothing; the Release object was never created, so "Latest" read the
  old version). The Release notes are the new `CHANGELOG.md` section, leak-scanned before publishing
  (generic patterns; project-specific strings go in an EXTERNAL file named by `TEPNA_RELEASE_DENYLIST`).
- **100% local. No network, no CDN, ever.** Fonts are system stacks. The bundler inlines assets.
- **Frozen / do-not-touch:** the bus name **`Ganglior`** (the Integrator still reads a `fascia` input
  alias for back-compat). Retired grade words (`CLAUDE.md` §🎫 lists them) must not reappear.
- **Known non-issues** (see `CLAUDE.md` — don't "fix" these): no `*.woff2` / `@font-face` by design;
  the deliberate node-local `parseTimestamp` variants; the finished
  `docs-archive/REFACTOR-BRIEF-modularize-Dexes.md`.

### 6.1 Branch creation on the mounted working volume (environment friction, not a code defect)

⚠️ **Re-verified 2026-09-20 on rig-x870: the primary checkout has MOVED and this friction no longer
applies to it.** `~/Tepna` is on **ext4**, `/run/media/michal/647A504F7A50205A` is not mounted
at all, and the volume behind that UUID is NTFS (`nvme0n1p3`) — not the exFAT that
`DEEP-AUDIT-III-FOLLOWUPS §3` names. `ntfs` and `ntfs3` are both correct and name different layers:
measured on the one NTFS volume currently mounted, `findmnt` reports **`ntfs3`** (the kernel driver,
which is what the 2026-07-28 reading used) while `lsblk` reports **`ntfs`** (the on-disk format), and
`/proc/filesystems` registers both. Only the exFAT label is wrong. A second checkout does still sit on an NTFS mount
(`/run/media/michal/data/Tepna`), but its last commit is **2026-07-22**, so nobody works it: it is not the
primary. The section is kept because the symptoms are real for anyone whose checkout IS on such a mount
— it is now a conditional warning, not a description of this repo's main working copy.

On a checkout under an NTFS/exFAT mount, git's ref/config writes are occasionally unhappy:
`git worktree add` fails intermittently with *"unable to write upstream branch configuration"* and has
once left a **locked, empty worktree entry** that needed `git worktree remove -f -f`; `git checkout -b`
has hung ~2 minutes on a stale ref lock. Three workarounds carried the whole #449–#464 run
(DEEP-AUDIT-III-FOLLOWUPS §3):

```sh
git worktree add --no-track ../wt-<task> origin/main   # skip the upstream-config write that fails
git switch --detach origin/main                        # or work detached, no local branch at all
git push HEAD:refs/heads/<name>                        # publish without a tracked local branch
```

Plain file I/O and ordinary object-store reads are unaffected — this is specifically about writing refs
and branch config. If a git command hangs, suspect a stale `.git` lock before suspecting the repo.

---

## 6.5 You are not part of the team? How to send a change

Thank you. You do not need an invitation: make a fork and open a pull request against `main`.

**What happens next.** A person of the team reads your change first. Before that, the automatic checks can wait, and no tool of ours changes your branch or merges it. When the reader agrees, they add the label `outside-reviewed`, and the pull request can enter the merge queue. If you push again after that, we read the new commits too. For the team: the reader runs `node tools/outside-read.mjs <PR> <full commit>` with the commit that they read.

**Three text lines that the check `pr-compliance` wants:**

1. In the text of the pull request: `Rule 0: <what you searched for in this repository> → <what you found>`. A `git grep` is enough. It shows that the thing does not exist already.
2. In the text of the pull request: `Fleet-Session: outside`. Our own sessions write their name there.
3. In a new file `changes/<date>-<name>.md`, when you change code: one line that says what changes for the user. `changes/README.md` shows the form.

The same check wants short, plain sentences. If a line is absent or the check finds a long sentence, we help you. It does not stop your change.

**What you do not need to do.** Change the `.js` and `.src.html` files only. Do not commit the built pages (`OxyDex.html` and the others), the files in `provenance/` or the expected outputs in `uploads/`. We regenerate the fixtures and the built pages. A change below `.github/` does not go in from a fork: we make it again in a pull request of our own. Until we do that, some checks on your pull request can fail for this reason alone.

---

## 7. Where to go next

- **Visual map:** [How It's Wired — Architecture](wiring/How%20It's%20Wired%20-%20Architecture.html) — the whole system on one page.
- **Per-node wiring:** [the -Dex suite index](wiring/How%20It's%20Wired%20-%20the%20Dex%20Suite.html) — file stack, data flow, evidence ladder, limits and how-to for each node. It also covers the Integrator, SynthGen, the experiments and the papers.
- **The constitution:** `CLAUDE.md` (rules) · `ARCHITECTURE-PRINCIPLES.md` (the why) · `docs/LEXICON.md` (naming).
- **Deep dives (only when you need them):** `briefs/INTEGRATOR-BUILD-BRIEF.md`, `briefs/CPAPDEX-BUILD-BRIEF.md`,
  `briefs/SYSTEM-COHESION-BRIEF.md`, `briefs/CLOCK-UNIFY-BRIEF.md`, and the rest of the `*-BRIEF.md` set.

Drafts and synthetic experiments are for research and curiosity — **not a medical device, not for
diagnosis.** Label every claim honestly: simulation vs real-detector vs real-data.

Thanks for contributing. 🧠
