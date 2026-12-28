#!/usr/bin/env node
/*
 * tools/analysis-rerun.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═════════════════════════════════════════════════════════════════════════════
 * RE-RUN THE SYNTHETIC ANALYSIS TOOLS HEADLESSLY AND CAPTURE THEIR RESULT OBJECTS.
 *
 * Built for `briefs/COHORT-GEN-2.0-PAPER-RERUN-2026-09-15-BRIEF.md`: the six cohort-gen-pinned
 * papers are re-cut under 2.0, and each paper's numbers come from one browser tool. This drives
 * them and reads the result object each already publishes.
 *
 * ── §2.1 SEARCH BEFORE ASSERTING A CAPABILITY DOES NOT EXIST ──────────────────────────────────
 * `node tools/doc-search.mjs "headless driver playwright run analysis tool capture result global
 * file protocol"` → top hits SIGNAL-ADAPTER-PHASE9, the rerun brief itself, `ecgdex-dsp.js`. No
 * generic driver exists; the two in-repo drivers (`trio-power-headless.mjs`, `resp-acc-headless.mjs`)
 * are each bound to one page. Their IDIOMS are reused here rather than rediscovered — see §CSP below.
 *
 * ⚠️ AND THE SAME SEARCH RULE APPLIES TO THE PAGES: the brief this serves originally asserted these
 * tools expose NO result surface, from a grep for `window.__[A-Za-z]+` — a NAMING CONVENTION, not the
 * capability. Five of six publish `window.SHOUTY_CASE` and always did (#2543). The `RESULT_GLOBAL`
 * column below is the corrected inventory, and it is read from the pages, not assumed.
 *
 * ── §CSP · TWO CONSTRAINTS INHERITED FROM `trio-power-headless.mjs`, NOT REDERIVED ─────────────
 *   1. Drive the RUN BUTTON. A sync fallback, where one exists, takes a different code path.
 *   2. Poll with `page.evaluate()`, NEVER `waitForFunction` — these pages ship a CSP that refuses
 *      its string evaluation outright.
 * `file://` navigation works and needs `--allow-file-access-from-files`.
 *
 * ── §2.8 POOL SIZING, AND WHY THIS ONE IS SERIAL BY DEFAULT ───────────────────────────────────
 * Each page runs its OWN Web-Worker pool sized to the host (that is where the tool's parallelism
 * already lives). Running N pages at once therefore multiplies an already-saturating workload and
 * contends for the same cores, so the default is `--jobs 1` and the clamp is
 * `min(jobs, max(1, cpus - 2))`, floored at 1. `--jobs > 1` is available and is the caller's
 * measured choice, not the default.
 *
 * ── §2.2/§2.3 RESUMABLE, STOPPABLE, KILLABLE ──────────────────────────────────────────────────
 * Every completed tool is written to the checkpoint IMMEDIATELY, so `--resume` re-runs nothing that
 * finished. A SIGKILL loses at most the tool in flight. The checkpoint holds RESULTS, not a cursor,
 * so a partial answer is readable from it while the run is still going.
 *
 * ── §2.7 DEGRADE BY CAPABILITY, AND REPORT THE TIER ───────────────────────────────────────────
 * playwright present → `browser`. Absent → exit 2 with the install line; there is NO second tier and
 * that is stated rather than silently degraded: these numbers only exist inside the page.
 *
 * ── §2.2/§2.3 VERIFIED BY DOING, NOT BY ASSERTION (2026-09-15) ────────────────────────────────
 *   §2.3 — a 6-tool run was SIGKILLed with 2 units complete. Every owned process was gone on the
 *   next scan, and the checkpoint held 4180 bytes both immediately and 6 s later: no orphan writing
 *   after death.
 *   §2.2 — `--resume` then reported "2 tool(s) already in the checkpoint — not re-run" and finished
 *   the remaining 4. Output: **6 units, 0 duplicates, 0 re-scored** — the two pre-kill units carried
 *   their ORIGINAL timings (18196 ms, 4139 ms), which is what proves their results were reused
 *   rather than recomputed. Counting units alone would not have shown that.
 *
 * ⚠️ §2.9 — GENERIC ACROSS THE SIX TOOLS (one inventory row each, no per-tool code), but it has ONE
 *   caller: the cohort-gen/2.0 re-cut. Declared rather than claimed as multi-consumer.
 *
 * ⚠️ ONE CHECKPOINT PATH, SO TWO CONCURRENT RUNS OF THIS TOOL WOULD COLLIDE. Found while verifying:
 *   `CKPT` is a constant, so a second invocation shares the first's checkpoint and each would see
 *   the other's units as already done. Single-run use is the intended mode; `--out` is per-run but
 *   the checkpoint is not. Not fixed here, and stated so it is not discovered as data loss.
 *
 * ── §2.11 NOT IMPLEMENTED, DECLARED ───────────────────────────────────────────────────────────
 *   · Figure/PNG regeneration is DONE for 1:1 canvas→figure tools (`--figures`, staged to
 *     `.cache/rerun-figures/` rather than written over published artifacts). NOT done for a
 *     COMPOSITE figure — `cgm-hrv-coupling.html` publishes three canvases as one image, and panel
 *     assembly is declared `figures: null` rather than approximated, because writing one panel over
 *     a composite is silent corruption. Every entry declares the key, so ABSENCE cannot pass for
 *     'declared null' (asserted).
 *   · A STACKED figure IS done (PP-5, 2026-12-05). `qrs-yield` and `rmssd-equivalence` publish the
 *     page's three canvases one under the other, and the old PNG sizes give the layout exactly
 *     (16 px margin and gap). `figureStack` assembles that in the page. `cgm-hrv-coupling` is NOT
 *     that case: its published aspect matches no stack of its canvases, so it stays `figures: null`.
 *   · Paper text editing. The driver writes a JSON report; updating each paper is a human/agent edit
 *     against that report, deliberately not automated.
 *   · No comparison against the papers' published values — that needs the values parsed out of the
 *     papers, which is the next unit. This tool produces the LEFT side of that comparison only.
 *     ⚠ THE RECORD SAYS SO ITSELF: every published entry carries `comparedAgainstPaper: { done:
 *     false, reason }`, because this limitation used to live in this header alone while the artifact
 *     put `expect` beside a result with `err: null` and nothing between them (§∅).
 *   · The run PUBLISHES ITS OWN VERDICT. The record carries a `tepna.verdict/1` over the entries it
 *     published, and the process exit code comes from it through `tools/verdict-exit.mjs`: 0 when
 *     every tool captured, 1 when some did not (SHORTFALL is named in `failOn`, because a tool that
 *     captured nothing leaves its paper holding the number it published before), and 2 when the run
 *     captured nothing at all or refused before it started.
 *   · (RESOLVED 2026-09-16) `hrv-confound-analysis.html` had no result global. Its `RESULT` object
 *     was built and never assigned, so nothing outside the page could read it; publishing it as
 *     `window.HRV_CONFOUND` was a one-line source change. ⚠️ The edit belongs in
 *     `hrv-confound-analysis.js`, NOT the bundled `.html` — `build-analysis.mjs` re-inlines the
 *     source over any in-place edit, which silently reverted a first attempt.
 *   · THE PAPER COHORT SIZE IS ESTABLISHED FOR ONLY THREE OF SIX. Every page defaults to a DEMO
 *     cohort — 40, 45, 60, 250 subjects — while the papers report thousands (nights-icc 6,000;
 *     hrv-age-confound 20,000; cgm-hrv-coupling 6,000). Re-cutting at a page default would move
 *     every number for a reason unrelated to cohort-gen 2.0, which is the single most dangerous
 *     mistake available in this task. `rmssd-equivalence`, `qrs-yield` and `treatment-response`
 *     state no size that grep found — recorded as NOT ESTABLISHED rather than as "the papers omit
 *     it", because a failed grep is not a negative and this tool's own brief was corrected for
 *     exactly that error (#2543). `--paper-scale` REFUSES those three.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync, copyFileSync, unlinkSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { cpus } from 'node:os';
import { launch } from './pw-launch.mjs';
import { refuseUnknownArgvOrExit, isCliEntry } from './argv-guard.mjs';
import { dropCallerGitEnv } from './git-env.mjs';
import { judgeRootOrDie } from './write-root.mjs';
import { exitFor } from './verdict-exit.mjs';
import { makeVerdict } from './verdict-emit.mjs';
import { escapeRe } from './regex-escape-core.mjs';

/* THE TREE THIS RUN BUILDS, SWAPS AND JUDGES IS THE CALLER'S, NOT THIS FILE'S. Residue
   `2026-11-04-a-verdict-gate-judges-the-checkout-it-lives-in-not-the-one-it-ran-from`. Run by
   absolute path from a worktree, the line below would read the SHARED root: `gitIsClean(ROOT)` would
   clear another work-unit's tree, `build-analysis.mjs` would rebuild its pages, the swap would move
   its files, and the verdict would state all of that about a checkout the caller never named. The
   default serves a library import, which must never refuse; the CLI run replaces it through
   `judgeRootOrDie`. `CKPT` and `OUT` therefore resolve INSIDE `main`, after the replacement.

   WRITE-ROOT READING (brief WRITE-ROOT-ADOPTION-2026-11-03 §3, `pending` row 2026-12-17). The default
   outputs land in `.cache` of that replaced root, so the judge refusal stands before each write. */
let ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/* ── the inventory, READ from the pages (see §2.1) ═══════════════════════════════════════════ */
export const TOOLS = [
  {
    page: 'nights-icc-analysis.html',
    resultGlobal: 'NIGHTS_ICC',
    paper: 'nights-icc.html',
    inputs: { nSubj: 6000 },
    pageDefault: { nSubj: 40 },
    /* canvas id → published figure. 1:1 here. */
    figures: { curves: 'papers/figures/nights-icc-curves.png', iccbars: 'papers/figures/nights-icc-bars.png', repro: 'papers/figures/nights-icc-repro.png' },
    expect: 'MOVES — ODI ICC is dominated by the apnea spread 2.0 changed (measured 2026-09-15)'
  },
  {
    page: 'cgm-hrv-coupling-analysis.html',
    resultGlobal: 'CGM_HRV_COUPLING',
    paper: 'cgm-hrv-coupling.html',
    inputs: { nSubj: 6000 },
    pageDefault: { nSubj: 40 },
    /* Three canvases (scatter/driver/hypo) are published as ONE composite. They are not stitched —
       they already sit inside the page's own `.grid`, in the col-7 / col-5 / col-12 arrangement the
       published figure shows as top-left / top-right / bottom. So the composite is captured by
       SCREENSHOTTING THE CONTAINER, which reproduces the real layout instead of guessing at panel
       assembly. Measured: the published PNG is 909×518, which is not the sum of the canvases
       (640+520 wide, 360+280 tall) — i.e. it always was a scaled screenshot of this element. */
    /* ⚠️ COMPOSITE — AND AN ELEMENT SCREENSHOT DOES NOT REPRODUCE IT. Tested 2026-09-16 rather than
       assumed: the three canvases (scatter/driver/hypo) do sit in the page's `.grid`, but that
       element caps at 1132×1129 (aspect 1.003) at every viewport from 1280 px up, while the
       published figure is 909×518 (aspect 1.755) — and the published image carries NO card headers,
       which a page screenshot necessarily includes. So the published composite was assembled
       externally from the three canvases, and its layout parameters are recorded nowhere. Stitching
       to a guessed layout would change a published figure's appearance for no reason anyone asked
       for, so it is NOT done. `figureElement` capture exists (below) and is correct for a page whose
       published figure IS its rendered layout; this is not one. */
    figures: null,
    expect: 'partial — AHI-burden legs'
  },
  {
    page: 'qrs-equiv-analysis.html',
    resultGlobal: 'QRS_EQUIV',
    paper: 'rmssd-equivalence.html',
    inputs: { nSubj: 240 },
    pageDefault: { nSubj: 60 },
    figures: null,
    figureStack: { canvases: ['scatter', 'baPpg', 'baEcg'], dest: 'papers/figures/rmssd-equivalence.png' },
    expect: 'no change — cohort-wide'
  },
  {
    page: 'qrs-yield-analysis.html',
    resultGlobal: 'QRS_YIELD',
    paper: 'qrs-yield.html',
    inputs: { nSubj: 400 },
    pageDefault: { nSubj: 60 },
    figures: null,
    figureStack: { canvases: ['recall', 'dissoc', 'bias'], dest: 'papers/figures/qrs-yield.png' },
    expect: 'no change — cohort-wide'
  },
  {
    page: 'treatment-response-analysis.html',
    resultGlobal: 'TREATMENT_RESPONSE',
    paper: 'treatment-response.html',
    /* ⚠️ minN:10 is the PAPER's stated filter (>=10 nights); the page defaults to 6. A run at the
       default is not this paper's configuration, and the difference changes who qualifies. */
    inputs: { nSubj: 900, minN: 10 },
    pageDefault: { nSubj: 45 },
    figures: null,
    expect: 'CHANGE — severity-dependent'
  },
  {
    page: 'hrv-confound-analysis.html',
    resultGlobal: 'HRV_CONFOUND',
    paper: 'hrv-age-confound.html',
    inputs: { nIn: 20000 },
    pageDefault: { nIn: 250 },
    figures: { vsAge: 'papers/figures/hrv-vs-age.png', vsAhi: 'papers/figures/hrv-vs-ahi.png', roc: 'papers/figures/hrv-roc.png' },
    expect: 'hypothesis: cohort-wide — but nights-icc refuted the same prediction, so TEST it'
  }
];

/* ⚠️ `inputs: null` means THE PAPER'S COHORT SIZE IS NOT ESTABLISHED, not that the default is right.
   Running such a tool at its page default would re-cut the paper at 45–60 subjects against a figure
   computed on thousands, and every number would move for a reason that has nothing to do with
   cohort-gen 2.0. `--paper-scale` therefore REFUSES those tools rather than running them at a size
   nobody has justified. See §2.11. */
export function paperScaleReady(t) {
  return !!(t && t.inputs && Object.keys(t.inputs).length);
}

/* §2.7 — WHAT THE REFUSAL SAYS WHEN playwright CANNOT BE LOADED, and it depends on whether the repo
   declares it. It used to say `npm i -D playwright` unconditionally; `package.json` does not declare it,
   so a session following that line literally COMMITTED a dependency change it never intended. The
   instruction now never adds a dependency: with none declared it names the two ways to get the module
   without touching the manifest (link the checkout that has it — `node_modules` is gitignored — or
   `npm i --no-save`), and only once someone declares it does it say `npm ci`, which is why the
   `declared` answer is read from package.json rather than assumed. PURE. */
export function playwrightMissingLines(declared) {
  return declared
    ? ['playwright is not installed — it is declared in package.json, so `npm ci` installs it.']
    : [
        'playwright is not installed, and it is NOT declared in package.json — `npm ci` will not provide it.',
        '  · in a fresh worktree, link the checkout that has it: `ln -s <that checkout>/node_modules node_modules` (node_modules is gitignored)',
        '  · or install it without touching the manifest: `npm i --no-save playwright` (dev-only, never bundled)',
        '  Do not add it with -D / --save-dev unless you mean to put a dependency in the repo.'
      ];
}
export function playwrightDeclared(root) {
  try {
    const pj = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    return !!((pj.devDependencies && pj.devDependencies.playwright) || (pj.dependencies && pj.dependencies.playwright));
  } catch {
    return false; // unreadable manifest: do not claim a declaration that cannot be shown
  }
}

/* §2.8 — floors at 1, clamped to the host, never above what was asked */
export function poolSize(requested, nproc) {
  const want = Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : 1;
  return Math.max(1, Math.min(want, Math.max(1, (nproc || 1) - 2)));
}

/* §2.2 — a checkpoint that holds RESULTS, not a cursor */
export function loadCheckpoint(path) {
  try {
    const o = JSON.parse(readFileSync(path, 'utf8'));
    return o && typeof o === 'object' && o.done && typeof o.done === 'object' ? o : null;
  } catch {
    return null; // unreadable is DISCARDED, never half-trusted
  }
}
export function saveCheckpoint(path, obj) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + '.tmp';
  writeFileSync(tmp, JSON.stringify(obj, null, 1));
  renameSync(tmp, path); // atomic: a SIGKILL mid-write cannot truncate the checkpoint
}

/* §2.4 — the line a human reads while it runs. Shows a REAL captured key count, never a placeholder. */
export function progressLine(i, total, name, ms, keys) {
  const pct = total ? ((100 * i) / total).toFixed(0) : '0';
  const t = ms == null ? '' : '  ' + (ms / 1000).toFixed(1) + 's';
  const k = keys == null ? '  (no result global — uncapturable)' : '  ' + keys + ' top-level key(s) captured';
  return '  [' + i + '/' + total + '  ' + pct + '%]  ' + name + t + k;
}

/* Which tools still need running, given a checkpoint. Pure, so it is testable without a browser. */
/* ── WHAT THE RECORD SAYS ABOUT ITSELF ══════════════════════════════════════════

   THE PREDICTION AND THE MEASUREMENT RIDE IN ONE OBJECT, AND NOTHING SAID THEY WERE NEVER CONFRONTED.
   §2.11 states in prose that this tool produces the LEFT side only. The prose is honest and the
   ARTIFACT was not: a reader of `{ expect: 'no change — cohort-wide', err: null, result: {…} }` sees a
   prediction, no error and numbers. `err` is the object's only status word and it means "no exception
   was raised", which reads as "the prediction held". Measured 2026-12-08 on `hrv-confound-analysis`,
   whose own `expect` string ends "so TEST it": the published entry carried `err: null` and a
   17-key result, and no field anywhere recorded that nothing tested it.

   So the marker travels WITH every entry. It is not a comparison — parsing the papers' values is
   still the next unit (§2.11). It is the statement that the comparison did not happen (∅). */
export const COMPARISON_UNTESTED = Object.freeze({
  done: false,
  reason: 'this run captured the LEFT side only — no published paper value was parsed, so `expect` is an UNTESTED prediction (§2.11)'
});

/* PURE. One entry CAPTURED what it was asked for. Every tool in the inventory declares a non-null
   `resultGlobal` (asserted below), so a null `result` is never a legal outcome here — it is a capture
   that failed, exactly like a raised error. Both are read as one fact, because a consumer cannot
   distinguish them and neither one yields a number a paper can use. */
export function entryCaptured(d) {
  return !!d && d.err == null && d.result != null;
}

/* PURE. EVERY PUBLISHED ENTRY STATES IT, including one carried in from an older checkpoint.
   Measured 2026-12-08: with the marker written only at the loop's write site, a `--resume` run
   published 5 entries declaring the comparison untested and 1 — the resumed one — saying nothing.
   A silent entry among five declared ones reads as THE ONE THAT WAS COMPARED, which is worse than
   none of them carrying it. The claim is about this tool and never about one run: it compares
   nothing, ever (§2.11). So the record states it for every entry as it is PUBLISHED. */
export function withComparisonNote(done) {
  const out = {};
  for (const [k, v] of Object.entries(done || {})) out[k] = Object.assign({}, v, { comparedAgainstPaper: COMPARISON_UNTESTED });
  return out;
}

/* PURE. The population the exit code is computed over — THE PUBLISHED RECORD, never this run's loop.
   A `--resume` run whose loop attempts nothing still publishes every checkpoint entry, so a verdict
   taken from the loop would report a clean population over a record carrying failures. */
export function runPopulation(done) {
  const names = Object.keys(done || {});
  const captured = names.filter((n) => entryCaptured(done[n]));
  const failed = names.filter((n) => !entryCaptured(done[n]));
  return { eligible: names.length, checked: captured.length, excluded: failed.length, captured, failed, figureGaps: figureGaps(done) };
}

/* PURE. NOT_RUN is this tool's "could not look": an empty record, or a record in which no tool at all
   captured. SHORTFALL is reduced coverage — and this tool NAMES it in `failOn` (see the exit site),
   because a paper whose tool captured nothing keeps its previously published number. */
export function runStatus(pop) {
  if (!pop || pop.eligible === 0 || pop.checked === 0) return 'NOT_RUN';
  return pop.excluded === 0 && !(pop.figureGaps && pop.figureGaps.length) ? 'PASS' : 'SHORTFALL';
}

/* PURE. `--only` resolution, kept APART from the resume filter. ⚠ AN EMPTY `todo` IS LEGITIMATE: a
   fully-resumed run empties it through `pending()` and names the skip. So the refusal is keyed on
   "`--only` named no page", measured BEFORE that filter — never on "todo came out empty", which is
   the same bytes for a correct run and for a typo. */
/* THE PAGE THAT RUNS IS THE BUILT ONE, SO A STALE BUILD ANSWERS FOR OLD CODE. On 2026-12-27 a run of
   55 minutes at 20,000 persons ended PASS and carried no CPAP term, although `hrv-confound-analysis.js`
   had it: the `.html` still held the source of the day before, because a build output reaches main in a
   later commit. The builder compares each page with its sources, so ask it before the browser starts.
   Returns the refusal lines, or null when each page is current. */
export function staleRefusal(pages, isCurrent) {
  const stale = pages.filter((p) => !isCurrent(p));
  if (!stale.length) return null;
  return [
    '\u2298 REFUSING to run: could not look: ' + stale.length + ' of ' + pages.length + ' page(s) do not hold the present source: ' + stale.join(', '),
    '  A run on such a page gives the numbers of old code. Build first:',
    ...stale.map((p) => '    node tools/build-analysis.mjs --tool ' + p)
  ];
}
const builtFromPresentSource = (page) => {
  try {
    execFileSync(process.execPath, [join(ROOT, 'tools', 'build-analysis.mjs'), '--check', '--tool', page], { cwd: ROOT, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

export function resolveOnly(tools, only) {
  if (!only) return { picked: tools, unmatched: null };
  const picked = tools.filter((t) => t.page === only);
  return { picked, unmatched: picked.length === 0 ? only : null };
}

/* PURE. The verdict a published record earns. */
export function recordVerdict(done, opts) {
  const o = opts || {};
  const pop = runPopulation(done);
  const status = runStatus(pop);
  return makeVerdict({
    gate: 'analysis-rerun',
    tool: 'tools/analysis-rerun.mjs',
    status,
    population: { checked: pop.checked, eligible: pop.eligible, excluded: pop.excluded },
    criterion: { name: 'every tool in the published record captured its result object', threshold: 0, unit: 'tools that captured nothing', direction: 'lte' },
    /* ⚠ NOT_RUN CARRIES `result: null` — `verdict.js` refuses anything else, and it is right: a run
       that captured nothing measured nothing, so a `captured: []` would be a number standing in for
       an absence (∅). The names still reach the reader through `reason`. */
    result: status === 'NOT_RUN' ? null : { captured: pop.captured, failed: pop.failed, figureGaps: pop.figureGaps, paperScale: !!o.paperScale, comparedAgainstPaper: false },
    evidence: ['tools/analysis-rerun.mjs'].concat(o.out ? [o.out] : []),
    reason:
      pop.eligible === 0
        ? 'the record is empty — this run published no tool, so it measured nothing'
        : pop.checked === 0
          ? 'no tool in the record captured a result — ' + pop.failed.join(', ')
          : [
              pop.excluded ? pop.excluded + ' of ' + pop.eligible + ' tool(s) captured nothing: ' + pop.failed.join(', ') : null,
              pop.figureGaps.length ? pop.figureGaps.length + ' tool(s) did not write a requested figure: ' + pop.figureGaps.join(', ') : null
            ]
              .filter(Boolean)
              .join('; ') || null,
    commit: o.commit
  });
}

/* Shrike 872 S2: A REQUESTED FIGURE THAT WAS NOT WRITTEN IS A GAP IN THE RECORD. The loop warned
   and moved on, and the entry and the verdict said nothing, so a `--figures` run exited 0 with a
   figure absent. Each entry now names what it was asked to draw and what it did not write. PURE. */
export function figureGaps(done) {
  return Object.keys(done || {}).filter((n) => {
    const f = done[n] && done[n].figures;
    return !!f && Array.isArray(f.missing) && f.missing.length > 0;
  });
}

/* Shrike 872 S3: THE READ-BACK DECIDES. The page clamps or ignores a control it cannot take, and the
   read-back was printed and never compared, so the entry stamped the REQUEST as the cohort. PURE:
   one line per input whose read-back differs from the value asked for. */
export function scaleMismatch(inputs, applied) {
  const out = [];
  for (const k of Object.keys(inputs || {})) {
    const want = String(inputs[k]);
    const got = applied ? applied[k] : undefined;
    if (got !== want) out.push('#' + k + ' asked ' + want + ', page holds ' + (got === undefined ? 'nothing' : got));
  }
  return out;
}

/* Shrike 872 S1: THE SWAP IS PROVEN ON THE ARTIFACT, never assumed from the rebuild. The rebuild ran
   with its output ignored, and the entry carried no generator identity, so a page whose workers kept
   the repo generator entered the record as the old-generator arm. The proof is the generator's own
   `VERSION` literal, counted in the built page: every site that carried the repo generator before
   the rebuild must carry the swapped one after it, and no site may keep the repo's. PURE. */
export function generatorSites(html, ver) {
  if (ver == null) return 0;
  return (String(html || '').match(new RegExp("VERSION\\s*=\\s*'" + escapeRe(String(ver)) + "'", 'g')) || []).length;
}
export function generatorReach({ before, after, ver, repoVer }) {
  if (ver == null) return 'the swapped generator states no VERSION, so no site can show which generator it carries';
  if (ver === repoVer) return 'the swapped generator states the repo VERSION ' + ver + ', so no field can tell the two arms apart';
  const sitesBefore = generatorSites(before, repoVer);
  if (sitesBefore === 0) return 'the page carried no repo generator site before the rebuild, so the swap has nothing to reach';
  const sitesAlt = generatorSites(after, ver);
  const sitesRepo = generatorSites(after, repoVer);
  if (sitesAlt !== sitesBefore || sitesRepo !== 0) return 'the rebuilt page carries ' + sitesAlt + ' of ' + sitesBefore + ' generator site(s) as ' + ver + ' and ' + sitesRepo + ' still as ' + repoVer;
  return null;
}

export function pending(tools, ck, paperScale, generator) {
  const done = (ck && ck.done) || {};
  return tools.filter((t) => {
    const d = done[t.page];
    if (!d) return true;
    /* AN ERRORED ENTRY IS NOT DONE. `ck.done` is keyed by attempt, not by outcome, so a tool that
       captured nothing used to read as finished for every later `--resume`: measured 2026-12-08, a
       planted entry with `result: null` printed `1 tool(s) already in the checkpoint — not re-run`
       and republished its own error. An operator who re-runs to RECOVER a failure got the failure
       back. Retry it instead. */
    if (!entryCaptured(d)) return true;
    /* Shrike 872 S1: an entry scored under ANOTHER generator, or under none it named, is not done
       for this run. Only a caller that names its generator asks this. */
    if (generator !== undefined && ((d.generator && d.generator.version) || null) !== generator) return true;
    /* a unit scored at a DIFFERENT scale is not done for this run — see the note at the write site */
    return !!d.paperScale !== !!paperScale;
  });
}

/* ── A/B against an OLD generator ══════════════════════════════════════════════════════════════
   A re-cut that reports "under cohort-gen 2.0" silently credits the generator with every change the
   TOOL has undergone since the paper was published. Measured on `qrs-yield` 2026-09-16: recall and
   beat counts reproduce to 0.02 %, while precision moves 88.8 -> 98.8 %, SQI apnea 0.78 -> 0.977 and
   the rMSSD bias FLIPS SIGN — movement no cohort-shape refit can produce
   (`2026-09-16-recut-conflates-generator-and-tool-drift`).

   The control is to run the SAME tool against the OLD generator. Then:
       old-vs-published  = tool drift since publication
       new-vs-old        = the generator, and only the generator

   The analysis tools INLINE `cohort-gen.js`, into their blob workers as well as the page, so
   overriding a global at runtime does not reach the code that generates the cohort. The swap has to
   happen on disk followed by a rebuild — which is why this REFUSES on a dirty tree: a crash mid-run
   would otherwise leave a foreign generator in place, and `git status` is what makes that visible. */
export function gitIsClean(root) {
  try {
    return execFileSync('git', ['-C', root, 'status', '--porcelain'], { encoding: 'utf8' }).trim() === '';
  } catch {
    return false;
  }
}

async function main(argv) {
  const CKPT = join(ROOT, '.cache', 'analysis-rerun-checkpoint.json');
  /* Refuse a token nobody reads BEFORE a single tool is rebuilt or re-run. This one is the expensive
     case: a `--paper-scale` run is budgeted in HOURS (`--timeout-min` defaults to 120 under it), so a
     mistyped flag does not fail fast — it spends the afternoon computing the wrong configuration and
     writes it to `--out` as if it were the one that was asked for. */
  refuseUnknownArgvOrExit(
    argv,
    {
      valued: ['--cohort-gen', '--fig-dir', '--jobs', '--only', '--out', '--timeout-min'],
      boolean: ['--figures', '--paper-scale', '--resume', '--selftest', '--verdict-sample']
    },
    { tool: 'analysis-rerun' }
  );
  const opt = (n, d) => {
    const i = argv.indexOf(n);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
  };
  const flag = (n) => argv.includes(n);
  const RESUME = flag('--resume');
  const ONLY = opt('--only', null);
  const OUT = opt('--out', join(ROOT, '.cache', 'analysis-rerun-results.json'));
  const JOBS = poolSize(Number(opt('--jobs', '1')), cpus().length);
  const PAPER_SCALE = flag('--paper-scale');
  /* `--cohort-gen <file>` swaps that file over cohort-gen.js, rebuilds the target tool, runs, and
     restores. Pair a normal run with one of these to separate generator from tool drift. */
  const ALT_GEN = opt('--cohort-gen', null);
  /* ⚠️ SIZED FROM MEASUREMENT, NOT FROM A GUESS. The first paper-scale run used a hardcoded 24 min
     and nights-icc TIMED OUT at 1441 s while the page's own ETA read ~36 min — the budget was set
     before the work was measured, which is the §2.6 failure applied to a timeout. Default is now
     120 min, well above the slowest observed (hrv-confound at 20,000 is unmeasured and may exceed
     nights-icc's 36). A timeout that fires is reported as an error, never as an empty result. */
  const WAIT_MIN = Number(opt('--timeout-min', PAPER_SCALE ? '120' : '25'));
  const FIGURES = flag('--figures');
  /* figures land in a STAGING directory by default. Writing straight into `papers/figures/` would
     overwrite published artifacts from a run whose numbers nobody has reviewed yet; the caller
     copies them across deliberately after checking. */
  const FIG_DIR = opt('--fig-dir', join(ROOT, '.cache', 'rerun-figures'));

  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    /* §2.7 — one tier only, and the absence is stated, not degraded around */
    for (const line of playwrightMissingLines(playwrightDeclared(ROOT))) console.error(line);
    console.error('There is NO second tier: these numbers exist only inside the page.');
    return 2;
  }
  console.log('  tier      browser (playwright)   jobs ' + JOBS + '  — each page runs its own worker pool (§2.8)');

  /* swap the generator BEFORE anything runs, and guarantee the restore */
  const GEN = join(ROOT, 'cohort-gen.js');
  const BACKUP = GEN + '.ab-backup';
  const verOf = (txt) => (String(txt).match(/VERSION\s*=\s*'([^']+)'/) || [])[1] || null;
  const REPO_VER = existsSync(GEN) ? verOf(readFileSync(GEN, 'utf8')) : null;
  /* Shrike 872 S1: every entry names the generator it ran under. */
  let RUN_GEN = { version: REPO_VER, source: 'cohort-gen.js', sitesVerified: null };
  let swapped = false;
  const restoreGen = () => {
    if (!swapped) return;
    copyFileSync(BACKUP, GEN);
    unlinkSync(BACKUP);
    swapped = false;
    console.log('  restored  cohort-gen.js');
  };
  if (ALT_GEN) {
    if (!existsSync(ALT_GEN)) {
      console.error('--cohort-gen: no such file: ' + ALT_GEN);
      return 2;
    }
    if (!gitIsClean(ROOT)) {
      console.error('--cohort-gen REFUSES on a dirty tree: the swap is on-disk and a crash would leave a');
      console.error('foreign generator behind. `git status` is what makes that visible, so it must start clean.');
      return 2;
    }
    if (!ONLY) {
      console.error('--cohort-gen requires --only <tool>: the rebuild is per-tool.');
      return 2;
    }
    const pagePath = join(ROOT, ONLY);
    const before = existsSync(pagePath) ? readFileSync(pagePath, 'utf8') : '';
    copyFileSync(GEN, BACKUP);
    copyFileSync(ALT_GEN, GEN);
    swapped = true;
    /* restore even on SIGINT/SIGTERM, not only on the normal path */
    process.on('SIGINT', () => {
      restoreGen();
      process.exit(130);
    });
    process.on('SIGTERM', () => {
      restoreGen();
      process.exit(143);
    });
    const ver = verOf(readFileSync(GEN, 'utf8'));
    console.log('  generator SWAPPED to ' + (ver || '(no VERSION)') + ' from ' + ALT_GEN);
    execFileSync(process.execPath, [join(ROOT, 'tools', 'build-analysis.mjs'), '--tool', ONLY], { cwd: ROOT, stdio: 'ignore' });
    const reach = generatorReach({ before, after: existsSync(pagePath) ? readFileSync(pagePath, 'utf8') : '', ver, repoVer: REPO_VER });
    if (reach) {
      restoreGen();
      execFileSync(process.execPath, [join(ROOT, 'tools', 'build-analysis.mjs'), '--tool', ONLY], { cwd: ROOT, stdio: 'ignore' });
      console.error('\u2298 REFUSING to run: --cohort-gen did not reach ' + ONLY + ' — ' + reach);
      console.error('  this run examined NOTHING, and the page is rebuilt against the repo generator.');
      console.log(JSON.stringify(recordVerdict({}, { out: OUT, paperScale: PAPER_SCALE }), null, 2));
      return exitFor('NOT_RUN', { couldNotLook: true });
    }
    RUN_GEN = { version: ver, source: ALT_GEN, sitesVerified: generatorSites(before, REPO_VER) };
    console.log('  rebuilt   ' + ONLY + ' against ' + ver + ' — all ' + RUN_GEN.sitesVerified + ' generator site(s) verified in the page');
  }

  let ck = RESUME ? loadCheckpoint(CKPT) : null;
  if (!ck) ck = { started: null, done: {} };
  const sel = resolveOnly(TOOLS, ONLY);
  if (sel.unmatched !== null) {
    /* ⚠ REFUSE BEFORE THE BROWSER LAUNCH. Measured 2026-12-08 on `--only qrs-yield-analysis` (the
       PAPER name, not the page): the launch happened, the loop body never ran, the tool wrote
       `{"tools": {}}`, printed its own `results` line and returned 0. Not one line named the page that
       was asked for and never ran. */
    console.error('\u2298 REFUSING to run: --only ' + sel.unmatched + ' names no tool on this inventory');
    console.error('  this run examined NOTHING. The ' + TOOLS.length + ' page name(s) are:');
    for (const t of TOOLS) console.error('    ' + t.page + '   (paper ' + t.paper + ')');
    console.error('  — `--only` takes the PAGE, never the paper.');
    const v = recordVerdict({}, { out: OUT, paperScale: PAPER_SCALE });
    console.log(JSON.stringify(v, null, 2));
    return exitFor('NOT_RUN', { couldNotLook: true });
  }
  let todo = sel.picked.slice();
  const skipped = RESUME ? todo.length - pending(todo, ck, PAPER_SCALE, RUN_GEN.version).length : 0;
  todo = RESUME ? pending(todo, ck, PAPER_SCALE, RUN_GEN.version) : todo;
  if (skipped) console.log('  resume    ' + skipped + ' tool(s) already in the checkpoint — not re-run');

  const refusal = staleRefusal(
    todo.map((t) => t.page),
    builtFromPresentSource
  );
  if (refusal) {
    for (const line of refusal) console.error(line);
    console.log(JSON.stringify(recordVerdict({}, { out: OUT, paperScale: PAPER_SCALE }), null, 2));
    return exitFor('NOT_RUN', { couldNotLook: true });
  }

  const browser = await launch(chromium, {
    executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
    args: ['--allow-file-access-from-files']
  });

  let i = 0;
  const total = todo.length;
  for (const t of todo) {
    i++;
    const started = Date.now();
    const page = await browser.newPage();
    let captured = null,
      err = null,
      scaleApplied = null;
    const figs = FIGURES ? { requested: [], written: [], missing: [] } : null;
    try {
      await page.goto('file://' + join(ROOT, t.page), { waitUntil: 'load', timeout: 180000 });
      /* §CSP — evaluate(), never waitForFunction() */
      /* accepts either a page-side function (passed to evaluate) or a local async predicate, so the
         progress echo above can do its own evaluate and still share the CSP-safe poll loop */
      const until = async (fn, tries, ms, local) => {
        for (let k = 0; k < tries; k++) {
          if (local ? await fn() : await page.evaluate(fn)) return true;
          await new Promise((r) => setTimeout(r, ms));
        }
        return false;
      };
      if (!(await until(() => !!document.getElementById('run'), 60, 500))) throw new Error('no #run button appeared');
      if (t.resultGlobal == null) {
        err = 'no result global — uncapturable, see §2.11';
      } else {
        if (PAPER_SCALE) {
          if (!paperScaleReady(t)) throw new Error("--paper-scale: this tool's paper cohort size is not established; refusing to run it at the page default (§2.11)");
          const applied = await page.evaluate((inp) => {
            const got = {};
            for (const k of Object.keys(inp)) {
              const el = document.getElementById(k);
              if (!el) return { missing: k };
              el.value = String(inp[k]);
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
              got[k] = el.value;
            }
            return got;
          }, t.inputs);
          if (applied && applied.missing) throw new Error('input #' + applied.missing + ' not found on the page — the inventory is stale');
          const off = scaleMismatch(t.inputs, applied);
          if (off.length) throw new Error('--paper-scale: the page does not hold the cohort asked for — ' + off.join('; '));
          scaleApplied = applied;
          /* read BACK what the page holds, never trust the write: a control the page clamps or
             ignores would otherwise be reported as applied */
          console.log('      · paper scale applied ' + JSON.stringify(applied));
        }
        await page.evaluate(() => document.getElementById('run').click());
        /* §2.4 — the page's OWN progress, echoed while it runs. Without this a single-tool run
           prints nothing between launch and completion, and a slow tool is indistinguishable from a
           hung one. Measured on the first real run: 11 minutes of total silence, which is the
           failure §3.1 of the standard describes, produced by the standard's own author. Only
           CHANGES are printed, so a stalled page is visible as a line that stops advancing rather
           than as a wall of identical text. */
        let lastSeen = null;
        const ok = await until(
          async () => {
            const st = await page.evaluate(
              (g) => ({
                done: typeof window[g] !== 'undefined' && window[g] !== null,
                status: (document.getElementById('status') || {}).textContent || '',
                prog: ((document.getElementById('progBar') || {}).style || {}).width || ''
              }),
              t.resultGlobal
            );
            const line = st.status + ' ' + st.prog;
            if (line.trim() && line !== lastSeen) {
              lastSeen = line;
              console.log('      · ' + ((Date.now() - started) / 1000).toFixed(0).padStart(4) + 's  ' + st.status + (st.prog ? '  ' + st.prog : ''));
            }
            return st.done;
          },
          Math.ceil((WAIT_MIN * 60) / 2),
          2000,
          true
        );
        if (!ok) throw new Error('window.' + t.resultGlobal + ' never appeared within ' + WAIT_MIN + ' min');
        captured = await page.evaluate((g) => JSON.parse(JSON.stringify(window[g])), t.resultGlobal);
      }
    } catch (e) {
      err = String(e && e.message ? e.message : e);
    }
    /* A COMPOSITE figure is captured as an element screenshot of the container the page already
       lays the panels out in — see the inventory note. */
    if (FIGURES && captured && t.figureElement) {
      const dest = join(FIG_DIR, t.figureElement.dest.replace(/^papers\/figures\//, ''));
      mkdirSync(dirname(dest), { recursive: true });
      const el = page.locator(t.figureElement.selector).first();
      figs.requested.push(t.figureElement.dest);
      if ((await el.count()) === 0) {
        console.log('      ⚠ selector ' + t.figureElement.selector + ' matched nothing — composite NOT written');
        figs.missing.push(t.figureElement.dest);
      } else {
        await el.screenshot({ path: dest });
        figs.written.push(t.figureElement.dest);
        console.log('      · composite ' + t.figureElement.selector + ' → ' + dest);
      }
    }
    /* §2.11 was "figures not done". 1:1 canvas→PNG capture now IS done, for the tools whose figures
       are 1:1. */
    if (FIGURES && captured && t.figures) {
      for (const [canvasId, rel] of Object.entries(t.figures)) {
        const dataUrl = await page.evaluate((id) => {
          const c = document.getElementById(id);
          return c && c.toDataURL ? c.toDataURL('image/png') : null;
        }, canvasId);
        figs.requested.push(rel);
        if (!dataUrl) {
          console.log('      ⚠ canvas #' + canvasId + ' produced no image — figure NOT written');
          figs.missing.push(rel);
          continue;
        }
        figs.written.push(rel);
        const dest = join(FIG_DIR, rel.replace(/^papers\/figures\//, ''));
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, Buffer.from(dataUrl.split(',')[1], 'base64'));
        console.log('      · figure ' + canvasId + ' → ' + dest);
      }
    }
    /* A STACKED figure (PP-5, 2026-12-05). The published Figure 1 of `qrs-yield` and of
       `rmssd-equivalence` is the page's three canvases, one under the other: 16 px margin, 16 px gap,
       left-aligned, on the page background. The old PNG sizes prove it (672 x 1044 = 640 + 32 by
       340 + 320 + 320 + 64). The stack is assembled IN THE PAGE from the canvases' own pixels, so
       no layout parameter lives outside this file. A missing canvas writes NOTHING: a partial
       stack over a published figure is the mixed-generation picture the inventory note forbids. */
    if (FIGURES && captured && t.figureStack) {
      const dataUrl = await page.evaluate((ids) => {
        const cs = ids.map((id) => document.getElementById(id));
        if (cs.some((c) => !c || !c.toDataURL || !c.width || !c.height)) return null;
        const M = 16;
        const out = document.createElement('canvas');
        out.width = Math.max(...cs.map((c) => c.width)) + 2 * M;
        out.height = cs.reduce((h, c) => h + c.height, 0) + M * (cs.length + 1);
        const g = out.getContext('2d');
        g.fillStyle = getComputedStyle(document.body).backgroundColor;
        g.fillRect(0, 0, out.width, out.height);
        let y = M;
        for (const c of cs) {
          g.drawImage(c, M, y);
          y += c.height + M;
        }
        return out.toDataURL('image/png');
      }, t.figureStack.canvases);
      figs.requested.push(t.figureStack.dest);
      if (!dataUrl) {
        console.log('      ⚠ a canvas of ' + t.figureStack.canvases.join(', ') + ' is absent or empty — stack NOT written');
        figs.missing.push(t.figureStack.dest);
      } else {
        figs.written.push(t.figureStack.dest);
        const dest = join(FIG_DIR, t.figureStack.dest.replace(/^papers\/figures\//, ''));
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, Buffer.from(dataUrl.split(',')[1], 'base64'));
        console.log('      · stack ' + t.figureStack.canvases.join(' + ') + ' → ' + dest);
      }
    }
    await page.close();
    const ms = Date.now() - started;
    /* ⚠️ RECORD THE SCALE. Without it a `--resume` across a scale change silently serves
       demo-cohort numbers as the re-cut: the verification run leaves 40-subject results in the
       checkpoint, and a later `--paper-scale --resume` would skip those tools as "done". That is
       the very substitution --paper-scale exists to prevent, arriving through the resume path. */
    ck.done[t.page] = {
      paper: t.paper,
      expect: t.expect,
      comparedAgainstPaper: COMPARISON_UNTESTED,
      ms,
      err,
      paperScale: PAPER_SCALE,
      paperScaleApplied: scaleApplied,
      generator: RUN_GEN,
      figures: figs,
      result: captured
    };
    saveCheckpoint(CKPT, ck); // §2.2 — written IMMEDIATELY, so a kill loses at most the one in flight
    console.log(progressLine(i, total, t.page, ms, captured ? Object.keys(captured).length : null) + (err ? '  ⚠ ' + err : ''));
  }
  await browser.close();

  restoreGen();
  if (ALT_GEN) {
    /* the rebuild wrote the ALT generator into the tool; put the tool back too, or the next run
       silently scores under a generator nobody asked for */
    execFileSync(process.execPath, [join(ROOT, 'tools', 'build-analysis.mjs'), '--tool', ONLY], { cwd: ROOT, stdio: 'ignore' });
    console.log('  rebuilt   ' + ONLY + ' back against the repo generator');
    if (!gitIsClean(ROOT)) console.log('  ⚠ tree is NOT clean after restore — inspect `git status` before trusting the next run');
  }
  const verdict = recordVerdict(ck.done, { out: OUT, paperScale: PAPER_SCALE });
  writeFileSync(OUT, JSON.stringify({ generated: null, verdict, tools: withComparisonNote(ck.done) }, null, 1));
  console.log('');
  console.log('  results   ' + OUT);
  console.log('  ⚠ NUMBERS ONLY — figures, paper edits and the comparison against published values are');
  console.log('    NOT done here and are declared in the header (§2.11).');
  const pop = runPopulation(ck.done);
  console.log('  captured  ' + pop.checked + ' of ' + pop.eligible + ' tool(s) in the record' + (pop.excluded ? ';  CAPTURED NOTHING: ' + pop.failed.join(', ') : ''));
  console.log('  verdict   ' + verdict.status + (verdict.reason ? ' — ' + verdict.reason : ''));
  /* ⚠ SHORTFALL IS NAMED IN `failOn` ON PURPOSE, against this module's own criterion. A tool that
     captured nothing leaves its paper holding the number it published before, and the next step here
     is a human or agent editing those papers from this record. So reduced coverage is a FAILED run
     for this tool, and `tools/verdict-exit.mjs` requires the caller to say so rather than inherit a
     default. `return 0` used to fire for any number of errored tools: measured 2026-12-08, a 1-of-1
     run whose only tool threw returned 0. */
  return exitFor(verdict.status, { couldNotLook: true, failOn: ['SHORTFALL'] });
}

/* ── selftest ═════════════════════════════════════════════════════════════════════════════════ */
function selftest() {
  /* A caller can hold `GIT_DIR`, and `git init` below would then write to that repository (`git-env.mjs`). */
  dropCallerGitEnv();
  let bad = 0,
    good = 0;
  const A = (n, c, d) => {
    if (c) {
      good++;
      console.log('  ✓ ' + n);
    } else {
      bad++;
      console.log('  ✗ ' + n + (d ? '  — ' + d : ''));
    }
  };

  A('poolSize: floors at 1 even on a tiny host', poolSize(4, 1) === 1 && poolSize(4, 2) === 1);
  A('poolSize: never exceeds what was asked', poolSize(2, 64) === 2);
  A('poolSize: clamps to cpus-2', poolSize(99, 8) === 6);
  A('poolSize: a nonsense request becomes 1, not NaN', poolSize(Number.NaN, 8) === 1 && poolSize(-3, 8) === 1);

  const _stale = staleRefusal(['a.html', 'b.html'], (p) => p === 'a.html') || [];
  A('stale page: the run is refused, and it names the page and its build command', /could not look: 1 of 2/.test(_stale[0]) && /--tool b\.html$/.test(_stale.at(-1)), _stale.join(' | '));
  A('CONTROL: pages that hold the present source are not refused', staleRefusal(['a.html'], () => true) === null);
  A('stale page: a page that the builder does not know is not taken as current', builtFromPresentSource('no-such-analysis.html') === false);

  const _undeclared = playwrightMissingLines(false).join('\n');
  A(
    'refusal: with playwright undeclared it names the symlink and --no-save, never a command that adds a dependency',
    /ln -s/.test(_undeclared) && /--no-save/.test(_undeclared) && !/i -D playwright/.test(_undeclared)
  );
  A('refusal: …and says plainly that `npm ci` will not provide it', /NOT declared/.test(_undeclared) && /npm ci. will not/.test(_undeclared));
  A(
    'refusal: once declared, it says `npm ci` and no longer claims it is undeclared',
    /npm ci/.test(playwrightMissingLines(true).join('\n')) && !/NOT declared/.test(playwrightMissingLines(true).join('\n'))
  );
  A(
    'refusal: the claim is checked against THIS repo — package.json must not declare it while the message says it is absent',
    playwrightDeclared(ROOT) === false || /npm ci/.test(playwrightMissingLines(playwrightDeclared(ROOT)).join('\n'))
  );
  A('refusal: an unreadable manifest claims no declaration', playwrightDeclared(join(ROOT, 'tools', 'no-such-dir')) === false);

  const ck = join(ROOT, '.cache', 'analysis-rerun-selftest.json');
  saveCheckpoint(ck, { started: null, done: { 'a.html': { ms: 1 } } });
  A('checkpoint: round-trips', (loadCheckpoint(ck) || {}).done['a.html'].ms === 1);
  writeFileSync(ck, '{ not json');
  A('checkpoint: unreadable is discarded, never half-trusted', loadCheckpoint(ck) === null);
  A('checkpoint: absent returns null, not a crash', loadCheckpoint(ck + '.nope') === null);

  const T = [{ page: 'a.html' }, { page: 'b.html' }, { page: 'c.html' }];
  A('pending: with no checkpoint, everything is pending', pending(T, null).length === 3);
  A(
    'pending: a completed tool is not re-run',
    pending(T, { done: { 'b.html': { err: null, result: { k: 1 } } } })
      .map((x) => x.page)
      .join(',') === 'a.html,c.html'
  );
  const CAP = { err: null, result: { k: 1 } };
  A('pending: an all-done checkpoint leaves nothing', pending(T, { done: { 'a.html': CAP, 'b.html': CAP, 'c.html': CAP } }).length === 0);
  A(
    'pending: a unit scored at the OTHER scale is NOT treated as done — a resume must not serve demo numbers as the re-cut',
    pending(T, { done: { 'a.html': { paperScale: false } } }, true)
      .map((x) => x.page)
      .join(',') === 'a.html,b.html,c.html'
  );
  A(
    'pending: a unit scored at the SAME scale is skipped',
    pending(T, { done: { 'a.html': { paperScale: true, err: null, result: { k: 1 } } } }, true)
      .map((x) => x.page)
      .join(',') === 'b.html,c.html'
  );

  /* §2.4 — the line must carry a REAL captured count, and must not claim one when there is none */
  A('progressLine: reports a real key count', /3 top-level key\(s\)/.test(progressLine(1, 6, 'x.html', 1000, 3)));
  A('progressLine: names an uncapturable tool rather than printing 0', /uncapturable/.test(progressLine(1, 6, 'x.html', 1000, null)));
  A('progressLine: shows elapsed seconds', /1\.0s/.test(progressLine(1, 6, 'x.html', 1000, 3)));

  /* the inventory must match the pages it claims to describe — a stale table is the §2.1 failure */
  let mismatch = [];
  for (const t of TOOLS) {
    const f = join(ROOT, t.page);
    if (!existsSync(f)) {
      mismatch.push(t.page + ' missing');
      continue;
    }
    const src = readFileSync(f, 'utf8');
    if (t.resultGlobal && !src.includes('window.' + t.resultGlobal + ' = ')) mismatch.push(t.page + ' lacks window.' + t.resultGlobal);
    if (!t.resultGlobal && /window\.[A-Z][A-Z0-9_]{2,} = /.test(src.slice(src.indexOf('</style>')))) {
      /* a tool declared surface-less that HAS one would send the driver past a capturable result */
    }
    if (!/id="run"/.test(src)) mismatch.push(t.page + ' has no #run button');
  }
  A('inventory: every listed page exists, has #run, and publishes the global it claims', mismatch.length === 0, mismatch.join('; '));
  A('inventory: covers all six papers of the rerun brief', new Set(TOOLS.map((t) => t.paper)).size === 6);
  /* every tool now publishes a result global — hrv-confound's was added in this change. If a future
     tool arrives without one, this reds rather than letting it be skipped silently. */
  A(
    'inventory: every tool publishes a result global',
    TOOLS.filter((t) => t.resultGlobal == null).length === 0,
    TOOLS.filter((t) => t.resultGlobal == null)
      .map((t) => t.page)
      .join(';')
  );

  /* §2.11 — the refusal must be REAL: a tool with no established paper size must not run at the
     page default, and one WITH a size must not be refused. Both directions, or the guard is
     untested in the direction that matters. */
  A('paperScaleReady: true when a paper cohort size is established', paperScaleReady({ inputs: { nSubj: 6000 } }) === true);
  A('paperScaleReady: FALSE when it is not — the tool refuses rather than using the demo default', paperScaleReady({ inputs: null }) === false);
  A('paperScaleReady: an empty inputs object is not "established"', paperScaleReady({ inputs: {} }) === false);
  /* the A/B guard must REFUSE on a dirty tree: the swap is on-disk, and a crash would otherwise
     leave a foreign generator in place. Both directions, on a scratch repo. */
  {
    const scratch = join(ROOT, '.cache', 'ab-guard-probe');
    try {
      /* ⚠️ MUST BE IDEMPOTENT. A first version left the scratch repo with a modified file, so the
         SECOND run found it already dirty, `git commit` failed with nothing-to-commit, and the probe
         reported a failure that had nothing to do with the code under test. A selftest that only
         passes once is worse than none: it goes red in the suite while passing by hand. */
      rmSync(scratch, { recursive: true, force: true });
      mkdirSync(scratch, { recursive: true });
      execFileSync('git', ['-C', scratch, 'init', '-q'], { stdio: 'ignore' });
      execFileSync('git', ['-C', scratch, 'config', 'user.email', 'p@x'], { stdio: 'ignore' });
      execFileSync('git', ['-C', scratch, 'config', 'user.name', 'p'], { stdio: 'ignore' });
      writeFileSync(join(scratch, 'a.txt'), 'x');
      execFileSync('git', ['-C', scratch, 'add', 'a.txt'], { stdio: 'ignore' });
      execFileSync('git', ['-C', scratch, 'commit', '-qm', 'i'], { stdio: 'ignore' });
      A('gitIsClean: true on a committed tree', gitIsClean(scratch) === true);
      writeFileSync(join(scratch, 'a.txt'), 'y');
      A('gitIsClean: FALSE once a tracked file is modified — what makes the on-disk swap recoverable', gitIsClean(scratch) === false);
      A('gitIsClean: false rather than a throw on a non-repo path', gitIsClean(join(ROOT, '.cache', 'ab-not-a-repo')) === false);
    } catch (e) {
      A('gitIsClean: probe ran', false, e.message);
    }
  }

  A(
    'inventory: ALL SIX tools now carry a paper cohort size — none is refused',
    TOOLS.filter(paperScaleReady).length === 6,
    TOOLS.filter((t) => !paperScaleReady(t))
      .map((t) => t.page)
      .join(';')
  );
  A(
    'inventory: every page default is SMALLER than the paper size it stands in for (the trap this guards)',
    TOOLS.filter(paperScaleReady).every((t) => {
      const k = Object.keys(t.inputs)[0];
      return t.pageDefault && t.pageDefault[k] < t.inputs[k];
    })
  );
  /* the input ids in the inventory must exist on the page, or --paper-scale writes nothing and the
     run silently uses the demo cohort */
  const badInput = TOOLS.filter(paperScaleReady).filter((t) => {
    const src = readFileSync(join(ROOT, t.page), 'utf8');
    return Object.keys(t.inputs).some((k) => !src.includes('id="' + k + '"'));
  });
  A('inventory: every paper-scale input id exists on its page', badInput.length === 0, badInput.map((t) => t.page).join(';'));

  /* figureStack (PP-5): the stack names canvases that EXIST on its page, writes under
     papers/figures/, and never shares a tool with another capture form. */
  const stacks = TOOLS.filter((t) => t.figureStack);
  const badStack = stacks.filter((t) => {
    const src = readFileSync(join(ROOT, t.page), 'utf8');
    return !t.figureStack.canvases.length || t.figureStack.canvases.some((id) => !src.includes('<canvas id="' + id + '"'));
  });
  A('figureStack: every stacked canvas exists on its page', badStack.length === 0, badStack.map((t) => t.page).join(';'));
  A(
    'figureStack: two tools declare one — qrs-equiv and qrs-yield',
    stacks
      .map((t) => t.page)
      .sort()
      .join(';') === 'qrs-equiv-analysis.html;qrs-yield-analysis.html'
  );
  A(
    'figureStack: its destination sits under papers/figures/',
    stacks.every((t) => t.figureStack.dest.startsWith('papers/figures/'))
  );
  A(
    'figureStack: a tool never pairs a stack with a 1:1 map or an element capture',
    stacks.every((t) => !t.figures && !t.figureElement)
  );

  /* figures: the inventory must name canvases that EXIST, and must not claim a 1:1 mapping for a
     tool whose figures are composite — writing one panel over a composite is silent corruption */
  const badFig = TOOLS.filter((t) => t.figures).filter((t) => {
    const src = readFileSync(join(ROOT, t.page), 'utf8');
    return Object.keys(t.figures).some((c) => !src.includes('id="' + c + '"'));
  });
  A('figures: every named canvas exists on its page', badFig.length === 0, badFig.map((t) => t.page).join(';'));
  A(
    'figures: EVERY tool declares the key — absence must not pass for "declared null"',
    TOOLS.every((t) => Object.hasOwn(t, 'figures')),
    TOOLS.filter((t) => !Object.hasOwn(t, 'figures'))
      .map((t) => t.page)
      .join(';')
  );
  A('figures: a tool whose published figure is composite declares figures:null rather than a partial map', TOOLS.find((t) => t.page === 'cgm-hrv-coupling-analysis.html').figures === null);
  A(
    'figures: every mapped destination sits under papers/figures/',
    TOOLS.filter((t) => t.figures).every((t) => Object.values(t.figures).every((v) => v.startsWith('papers/figures/')))
  );
  A(
    'figureElement: its destination also sits under papers/figures/',
    TOOLS.filter((t) => t.figureElement).every((t) => t.figureElement.dest.startsWith('papers/figures/'))
  );
  A(
    'figureElement: the composite tool has NONE — an element screenshot was TESTED and does not reproduce its published figure',
    !TOOLS.find((t) => t.page === 'cgm-hrv-coupling-analysis.html').figureElement
  );
  A(
    'figures: a tool never declares BOTH a 1:1 map and an element capture — they would race to the same dest',
    TOOLS.every((t) => !(t.figures && t.figureElement))
  );

  /* ── 455.1 / 455.2 / 455.3 and the resume shape ════════════════════════════════════ */
  A('entryCaptured: a result with no error is captured', entryCaptured({ err: null, result: { k: 1 } }));
  A('entryCaptured: an error is NOT captured', !entryCaptured({ err: 'boom', result: { k: 1 } }));
  A('entryCaptured: a null result is NOT captured, even with no error — every tool declares a resultGlobal', !entryCaptured({ err: null, result: null }));
  A('entryCaptured: an absent entry is NOT captured', !entryCaptured(undefined) && !entryCaptured(null));
  A(
    'inventory: EVERY tool declares a non-null resultGlobal — the premise that makes a null result a FAILURE and not a declared absence',
    TOOLS.every((t) => typeof t.resultGlobal === 'string' && t.resultGlobal.length > 0),
    TOOLS.filter((t) => !t.resultGlobal)
      .map((t) => t.page)
      .join(';')
  );

  A('pending: an ERRORED entry is re-run — `ck.done` is keyed by attempt, not by outcome', pending(T, { done: { 'b.html': { err: 'never appeared', result: null } } }).length === 3);
  A('pending: an entry with a null result is re-run even with no error', pending(T, { done: { 'b.html': { err: null, result: null } } }).length === 3);
  A('CONTROL: the retry legs above did not simply break the skip — a captured entry at the same scale is still skipped', pending(T, { done: { 'b.html': CAP } }).length === 2);

  A('resolveOnly: no --only picks the whole inventory and flags nothing', resolveOnly(TOOLS, null).picked.length === TOOLS.length && resolveOnly(TOOLS, null).unmatched === null);
  A('resolveOnly: a real page picks exactly it', resolveOnly(TOOLS, 'qrs-yield-analysis.html').picked.length === 1 && resolveOnly(TOOLS, 'qrs-yield-analysis.html').unmatched === null);
  A(
    'resolveOnly: the PAPER name is unmatched and NAMED — the measured typo (`--only qrs-yield-analysis`)',
    resolveOnly(TOOLS, 'qrs-yield-analysis').picked.length === 0 && resolveOnly(TOOLS, 'qrs-yield-analysis').unmatched === 'qrs-yield-analysis'
  );
  A(
    'resolveOnly: it is keyed on --only ALONE, so a fully-resumed empty todo cannot reach the refusal',
    resolveOnly(TOOLS, null).unmatched === null && pending(TOOLS, { done: Object.fromEntries(TOOLS.map((t) => [t.page, CAP])) }).length === 0
  );

  A(
    'runPopulation: checked + excluded = eligible',
    (() => {
      const q = runPopulation({ a: CAP, b: { err: 'x', result: null } });
      return q.checked + q.excluded === q.eligible && q.eligible === 2;
    })()
  );
  A('runPopulation: it names the failures, never only counts them', runPopulation({ a: CAP, b: { err: 'x', result: null } }).failed.join(',') === 'b');
  A('runStatus: an empty record is NOT_RUN — it could not look', runStatus(runPopulation({})) === 'NOT_RUN');
  A('runStatus: a record in which NOTHING captured is NOT_RUN', runStatus(runPopulation({ a: { err: 'x', result: null } })) === 'NOT_RUN');
  A('runStatus: one failure among captures is SHORTFALL', runStatus(runPopulation({ a: CAP, b: { err: 'x', result: null } })) === 'SHORTFALL');
  A('runStatus: every tool captured is PASS', runStatus(runPopulation({ a: CAP, b: CAP })) === 'PASS');

  A('exit: a clean record exits 0', exitFor(runStatus(runPopulation({ a: CAP })), { couldNotLook: true, failOn: ['SHORTFALL'] }) === 0);
  A(
    'exit: ONE errored tool exits 1 — the measured defect was `return 0` for any number of them',
    exitFor(runStatus(runPopulation({ a: CAP, b: { err: 'x', result: null } })), { couldNotLook: true, failOn: ['SHORTFALL'] }) === 1
  );
  A(
    'exit: a run that captured nothing exits 2 — it could not look, which is not a failed rule',
    exitFor(runStatus(runPopulation({ a: { err: 'x', result: null } })), { couldNotLook: true, failOn: ['SHORTFALL'] }) === 2
  );
  A('exit: an empty record exits 2', exitFor(runStatus(runPopulation({})), { couldNotLook: true, failOn: ['SHORTFALL'] }) === 2);

  A('verdict: a mixed record validates under verdict.js and reports SHORTFALL', recordVerdict({ a: CAP, b: { err: 'x', result: null } }, { commit: null }).status === 'SHORTFALL');
  A('verdict: it names the tool that captured nothing in its reason', /\bb\b/.test(recordVerdict({ a: CAP, b: { err: 'x', result: null } }, { commit: null }).reason || ''));
  A('verdict: NOT_RUN carries result null, as verdict.js demands', recordVerdict({}, { commit: null }).result === null);
  A(
    'verdict: population arithmetic holds in the emitted object',
    (() => {
      const v = recordVerdict({ a: CAP, b: { err: 'x', result: null } }, { commit: null });
      return v.population.checked + v.population.excluded === v.population.eligible;
    })()
  );
  A(
    'verdict: a clean record reports PASS with a null reason',
    (() => {
      const v = recordVerdict({ a: CAP }, { commit: null });
      return v.status === 'PASS' && v.reason === null;
    })()
  );

  /* ── Shrike 872 ── */
  const FIG = (missing) => ({ err: null, result: { k: 1 }, figures: { requested: ['f.png'], written: missing ? [] : ['f.png'], missing: missing ? ['f.png'] : [] } });
  A('872 S2 · a requested figure not written makes the record SHORTFALL', runStatus(runPopulation({ a: FIG(true) })) === 'SHORTFALL');
  A('872 S2 · …so the run exits 1, never 0 over a gap', exitFor(runStatus(runPopulation({ a: FIG(true) })), { couldNotLook: true, failOn: ['SHORTFALL'] }) === 1);
  A('872 S2 · …and the reason names the tool', /did not write a requested figure: a/.test(recordVerdict({ a: FIG(true) }, { commit: null }).reason || ''));
  A(
    '872 S2 CONTROL · every figure written stays PASS with a null reason',
    recordVerdict({ a: FIG(false) }, { commit: null }).status === 'PASS' && recordVerdict({ a: FIG(false) }, { commit: null }).reason === null
  );
  A('872 S3 · a clamped input is a mismatch', scaleMismatch({ n: 500, d: 7 }, { n: '200', d: '7' }).join() === '#n asked 500, page holds 200');
  A('872 S3 · …and an absent read-back is one too', scaleMismatch({ n: 500 }, {}).length === 1);
  A('872 S3 CONTROL · a faithful read-back has no mismatch', scaleMismatch({ n: 500, d: 7 }, { n: '500', d: '7' }).length === 0);
  const GB = "var VERSION = 'g/2.0'; … var VERSION = 'g/2.0';";
  A(
    '872 S1 · a rebuild that kept one repo site does not reach',
    /1 still as g\/2.0/.test(generatorReach({ before: GB, after: "VERSION = 'g/1.0' VERSION = 'g/2.0'", ver: 'g/1.0', repoVer: 'g/2.0' }) || '')
  );
  A('872 S1 · a swap to the repo VERSION refuses', /same|repo VERSION/.test(generatorReach({ before: GB, after: GB, ver: 'g/2.0', repoVer: 'g/2.0' }) || ''));
  A('872 S1 · a swapped generator with no VERSION refuses', generatorReach({ before: GB, after: GB, ver: null, repoVer: 'g/2.0' }) !== null);
  A('872 S1 CONTROL · every site swapped reaches', generatorReach({ before: GB, after: "VERSION = 'g/1.0' VERSION='g/1.0'", ver: 'g/1.0', repoVer: 'g/2.0' }) === null);
  A('872 S1 · an entry under another generator is re-run', pending(T, { done: { 'b.html': { ...CAP, generator: { version: 'g/2.0' } } } }, undefined, 'g/1.0').length === 3);
  A('872 S1 · …and so is one that names no generator', pending(T, { done: { 'b.html': CAP } }, undefined, 'g/1.0').length === 3);
  A('872 S1 CONTROL · an entry under the same generator is skipped', pending(T, { done: { 'b.html': { ...CAP, generator: { version: 'g/1.0' } } } }, undefined, 'g/1.0').length === 2);
  A('comparison: the marker says the comparison did NOT happen', COMPARISON_UNTESTED.done === false);
  A(
    'comparison: a RESUMED entry written before the marker existed still gets it — the measured gap, where 1 silent entry among 5 declared ones read as the one that WAS compared',
    withComparisonNote({ 'legacy.html': { err: null, result: { k: 1 } } })['legacy.html'].comparedAgainstPaper.done === false
  );
  A('comparison: normalising does not drop the entry it annotates', withComparisonNote({ 'legacy.html': { err: null, result: { k: 1 }, ms: 5 } })['legacy.html'].ms === 5);
  A(
    'comparison: EVERY published entry carries it, never a subset',
    (() => {
      const r = withComparisonNote({ a: { err: null, result: { k: 1 } }, b: { err: 'x', result: null } });
      return Object.values(r).every((v) => v.comparedAgainstPaper === COMPARISON_UNTESTED);
    })()
  );
  A(
    "comparison: it does not mutate the record it reads — the checkpoint stays the operator's bytes",
    (() => {
      const src = { a: { err: null, result: { k: 1 } } };
      withComparisonNote(src);
      return !Object.hasOwn(src.a, 'compared' + 'AgainstPaper');
    })()
  );
  A('comparison: and it carries a reason, never a bare boolean', typeof COMPARISON_UNTESTED.reason === 'string' && COMPARISON_UNTESTED.reason.length > 20);
  A('comparison: the emitted verdict also states it compared nothing', recordVerdict({ a: CAP }, { commit: null }).result.comparedAgainstPaper === false);

  /* the three legs below read THIS FILE, so each needle is built from pieces — a leg that contains
     its own needle passes over itself and examines nothing */
  const self = readFileSync(join(ROOT, 'tools', 'analysis-rerun.mjs'), 'utf8');
  A('source: the published entry carries the untested-comparison marker', self.includes('compared' + 'AgainstPaper: COMPARISON_UNTESTED'));
  A('source: the record is published THROUGH the normaliser, so no path can publish an unmarked entry', self.includes('tools: with' + 'ComparisonNote(ck.done)'));
  A('source: no bare `return 0` remains at the end of main', !/\n  return 0;\n\}/.test(self));
  A('source: the CLI run resolves the tree it judges through the shared wrapper, never from this file', self.includes('ROOT = judge' + 'RootOrDie(import.meta.url)'));
  A('source: and the two examining-nothing branches stay outside that resolution, so neither can refuse', self.indexOf('--verdict' + '-sample') < self.indexOf('ROOT = judge' + 'RootOrDie'));
  A('872 source: the entry names its generator and its figures', self.includes('generator: ' + 'RUN_GEN,') && self.includes('figures: ' + 'figs,'));
  A('872 source: the read-back mismatch throws before the run', self.includes('if (off.length) ' + 'throw new Error'));
  A('872 source: an unreached swap refuses before the browser launch', self.indexOf('if (' + 'reach) {') > 0 && self.indexOf('if (' + 'reach) {') < self.indexOf('await ' + 'launch(chromium'));
  A('source: the exit code comes from the shared status map, with SHORTFALL declared', self.includes('exitFor(verdict.status, { couldNotLook: true, failOn: [' + "'SHORTFALL'" + '] })'));

  console.log('\n' + (bad ? '✗ ' + bad + ' failed' : '✓ all ' + good + ' assertions passed'));
  return bad ? 1 : 0;
}

const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI) {
  if (process.argv.includes('--selftest')) process.exit(selftest());
  else if (process.argv.includes('--verdict-sample')) {
    /* THE ADOPTION GATE RUNS THIS (brief VERDICT-CONTRACT §3b). It emits the object this tool
       publishes, over an EMPTY record, so the gate validates the real shape without a browser, a
       corpus or a page load. An empty record is NOT_RUN, which is the honest verdict for it. */
    console.log(JSON.stringify(recordVerdict({}, { out: null, paperScale: false }), null, 2));
    process.exit(0);
  } else {
    /* ADOPTED judgeRootOrDie (brief WRITE-ROOT §6.5). It stands HERE and not in the two branches
       above: `--selftest` and `--verdict-sample` read this file and examine no tree, so neither may
       refuse over a cwd. */
    ROOT = judgeRootOrDie(import.meta.url);
    process.exit(await main(process.argv.slice(2)));
  }
}
