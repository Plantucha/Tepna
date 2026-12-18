#!/usr/bin/env node
/*
 * tools/resp-acc-headless.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * Drive `resp-acc-analysis.html` THROUGH ITS OWN UI, headlessly, against a real corpus.
 *
 * MOTIONDEX-RESPIRATORY-RATE §6 recorded a regeneration "driven headlessly against the tool's ENGINE"
 * and left this open: *"Exercise the browser page itself end to end. The folder-ingest / FileReader /
 * render path is still unexercised."* That gap is the one this repo keeps re-learning — an engine with
 * a known-answer test, sitting behind a page nobody has run, is a passing gate over an unexercised
 * path. `resp-acc-analysis.js` is covered in both test lanes; `resp-acc-analysis-app.js` (the ingest,
 * the grouping, the FileReader, the table render) was covered nowhere.
 *
 * It is a TOOL and not a gate, deliberately: it needs a real gitignored corpus and a browser, so CI
 * cannot run it and pretending otherwise would be the hollow-gate pattern. Per PAPERS-ROADMAP §5.2
 * ("no number without a tool that reproduces it") the point is that the run is REPEATABLE, not that it
 * is automatic.
 *
 * ⚠ The picker is `<input webkitdirectory>`, so Playwright must be handed a DIRECTORY path, not a file
 * list — `setInputFiles` with individual paths fails outright. The directory must be shaped the way
 * `groupFiles()` expects: `Polar_H10_*_ACC.txt` at the top level, and the matching flow beside it
 * under `CPAP/YYYYMMDD/*_BRP.edf`.
 *
 * BOTH capture layouts are accepted — `_YYYYMMDD_HHMMSS_ACC.txt` (phone / Polar Sensor Logger) and
 * `_YYYYMMDDHHMMSS_ACC.txt` (capture host, no separator). This paragraph used to say the box layout
 * "silently contributes nothing"; that was true of `groupFiles()` once, was fixed in the parser
 * (`RespAccAnalysis.sessionStamp`, gated by `resp-acc-analysis · corpus · absence`), and the fix never
 * reached this file — see the pre-flight below, which kept its own copy of the OLD regex and therefore
 * announced "0 of 193 name-matching" three lines before the page grouped 188 nights from them.
 * The pre-flight now CALLS `sessionStamp`, so there is one rule and it cannot drift again.
 *
 * WHICH PAPER GETS WHICH FIGURE (settled 2026-09-22, residue 2026-09-20-sibling-papers-have-no-figure-source):
 *   · `papers/acc-respiratory-rate.html`  — Bland-Altman · coverage · per-night MAE   (3, since 2026-09-20)
 *   · `papers/cpap-flow-reference.html`   — reference self-noise · clock drift        (2, added here)
 *   · `papers/effort-typing-null.html`    — NONE, deliberately. The row left "does this paper NEED a
 *     figure" explicitly NOT ASSESSED. Assessed: it is a negative result whose evidence is two tables,
 *     with zero figure references in its text, and its DRAFT condition is the corpus regeneration, not
 *     an image. Emitting something for it would be the fabricated close the row warned about, so this
 *     tool writes nothing for it and says so here rather than leaving a silent absence.
 *
 * Stage by HARDLINK, not copy — an ACC night is ~300 MB:
 *     T=/path/staged; mkdir -p "$T/CPAP/20260610"
 *     ln "<corpus>/Polar_H10_..._20260610_211538_ACC.txt" "$T/"
 *     ln "<corpus>/CPAP/20260610/20260610_204840_BRP.edf" "$T/CPAP/20260610/"
 * (hardlink needs one filesystem; the corpus and the staging dir are both on the data volume.)
 *
 * Usage:
 *   node tools/resp-acc-headless.mjs <staged-dir> [--url http://host:port] [--figures <out-dir>]
 *   (no --url: the tool serves this checkout itself on a port the OS gives — tools/repo-origin.mjs)
 *
 * `--figures <out-dir>` writes the page's FIVE canvases — Bland-Altman, coverage and per-night MAE for
 * `papers/acc-respiratory-rate.html`, plus reference self-noise and clock drift for
 * `papers/cpap-flow-reference.html` (2026-09-22) — as
 * PNGs named exactly as the page's own download buttons name them, so a run reproduces the published
 * figures rather than a look-alike. Read straight off the live canvas via `toDataURL`; nothing is
 * re-plotted here, so there is no second drawing implementation to drift from the one on screen.
 *
 * THE WRITE READING (§3 of `WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md`). The two dated records land in
 * `analysis/published-numbers`, which git tracks. Both records resolve that directory through
 * `writeRootOrDie`, before the long compute. The figures go only to the path that `--figures` gives.
 * ═══════════════════════════════════════════════════════════════════════════════════════════ */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { launch } from './pw-launch.mjs';
import { refuseUnknownArgvOrExit, isCliEntry } from './argv-guard.mjs';
import { PRODUCER_COMMIT_NOTE } from './fold-generation.mjs';
import { populationVerdict, snapshotEntries } from './corpus-scope-core.mjs';
import { refuseForeignPage, serveRepo } from './repo-origin.mjs';
import { judgeRootOrDie, writeRootOrDie } from './write-root.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* `--url` and `--figures` are read by index, so a mistyped third flag becomes neither, and a mistyped
   FIRST token becomes the staged directory. Both are refused here. */
/* The refusal must fire for the CLI ONLY. `process.argv` belongs to whoever is running, so a
   module-level refusal reads the IMPORTER's arguments — measured: the suite's `--jobs=auto`
   reached dual-clock-rate's guard through `await import()` and reded step 14 of 40. */
const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI) refuseUnknownArgvOrExit(process.argv.slice(2), { valued: ['--url', '--figures'], boolean: ['--verdict-sample', '--selftest'], positional: true }, { tool: 'resp-acc-headless' });
const SAMPLE_AT = '2026-10-28T00:00:00Z';

/* THE ADOPTION SAMPLE prints the object ALONE, because `verdict-adoption` parses this stdout as
   JSON — the ordinary run prints the same object after a human line, which is right for a reader
   and unparseable for the checker. The names are synthetic and no commit identity is claimed, which
   is what `commitReason` says rather than a sha that would imply the sample was measured. */
/* 🔴 A NULL COMMIT OWES THIS RUN'S OWN REASON (Shrike report 472, minor). The catch returned null
   and the record carried only `PRODUCER_COMMIT_NOTE`, which is the shared sentence about what the
   field is worth — not an account of why THIS cut has no commit. A reader then cannot tell a run
   outside a checkout from a git that refused. */
/* THE THREE HELPERS BELOW STAY MODULE-LOCAL, not exported. This file is a script: its body refuses a
   missing staged directory and exits, so an importer would die before its first line, and the suite
   group `no exporting tool exits from a bare top-level block` keys on exactly that pair (row
   2026-10-30-a-module-level-guard-travels-with-the-import). The selftest reads them in place. */
function producerCommitOf(read = null) {
  const ask =
    read ||
    (() =>
      createRequire(import.meta.url)('node:child_process')
        .execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: judgeRootOrDie(import.meta.url), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
        .trim());
  try {
    const commit = ask();
    return commit ? { commit, reason: null } : { commit: null, reason: 'git answered an empty sha for HEAD' };
  } catch (e) {
    return {
      commit: null,
      reason: `git could not name HEAD: ${String((e && e.message) || e)
        .split('\n')[0]
        .slice(0, 120)}`
    };
  }
}

/* ONE CELL PARSER AT MODULE SCOPE, so the published sums and the legs below read a cell the same
   way. It answers null for a cell the page rendered as an em dash or left empty — that absence is
   the tool's own convention, used verbatim by every `filter((v) => v != null)` beside it. */
const numCell = (v) => {
  const raw = String(v == null ? '' : v);
  /* A RANGE IS NOT ONE NUMBER (Shrike report 670 F1). The strip below deletes every separator, so
     `1\u20132` read as 12 and `0.3 (0.1\u20130.5)` as 0.3 by luck. A cell holding two numbers is
     not a value this parser can name, so it answers null like any other unreadable cell. */
  if ((raw.match(/\d+(?:\.\d+)?/g) || []).length !== 1) return null;
  const x = parseFloat(raw.replace(/[^0-9.+\u2212-]/g, '').replace('\u2212', '-'));
  return Number.isFinite(x) ? x : null;
};

/* 🔴 A SUM OVER AN ABSENT CELL IS NOT THE COHORT'S TOTAL (Shrike report 472, read 2026-12-09).
   `numCell` answers null for a cell the page rendered as `—`, and the two sums folded that null to
   0 with `|| 0`. A night with no `hours` cell therefore under-stated a PUBLISHED number while the
   record still asserted it as the measurement, and nothing counted the folded nights. The sums now
   skip an absent cell and carry their own n beside them, which is what reduced coverage owes under
   §∅; a sum over no night at all is null, never a zero total. The claim builder is a FUNCTION so
   the call site holds no arithmetic that could fold a null again. */
function publishedSums(rows, toNumber = numCell) {
  const fold = (key) => {
    const read = rows.map((r) => toNumber(r[key]));
    const have = read.filter((v) => v != null);
    return { sum: have.length ? have.reduce((a, v) => a + v, 0) : null, nights: have.length, nightsAbsent: read.length - have.length };
  };
  const h = fold('hours');
  const e = fold('epochs');
  return {
    hours: h.sum == null ? null : +h.sum.toFixed(1),
    hoursNights: h.nights,
    hoursNightsAbsent: h.nightsAbsent,
    epochs: e.sum,
    epochsNights: e.nights,
    epochsNightsAbsent: e.nightsAbsent
  };
}

/* THE PAGE MUST CONFIRM THE MEDIAN (Shrike report 670 S2). The record publishes the reference
   median only when the page's own `#refSummary` sentence states the same number. A sentence with no
   number used to read as agreement, so an unconfirmed median went out as a confirmed one. Now an
   absent second spelling withholds the median and names why. */
function refMedianOf(refMedian, refSaid) {
  if (refMedian == null) return { value: null, refusal: null };
  if (refSaid == null) return { value: null, refusal: `the page's #refSummary states no br/min number, so the table median (${refMedian}) has no second spelling and refMedianMae is withheld` };
  if (Math.abs(refMedian - refSaid) > 0.005)
    return { value: null, refusal: `the median of the rendered table (${refMedian}) and the page's own #refSummary (${refSaid}) disagree, so refMedianMae is withheld` };
  return { value: refMedian, refusal: null };
}

/* A RUN THAT SCORED NO NIGHT IS NOT A PASS (Shrike report 670 S3). `rows` counts every body row of
   every table, and the clock table fills even when no night scores. The exit now also needs one
   scored night in the per-night table, with or without `--figures`. */
function runVerdict({ rows, scored, errs, figdir, wrote }) {
  const reasons = [];
  if (!(rows > 0)) reasons.push('the page rendered no table row');
  if (scored == null) reasons.push('the page rendered no per-night table, so no scored night could be counted');
  else if (scored === 0) reasons.push('the per-night table holds no scored night');
  if (errs > 0) reasons.push(`${errs} console error(s)`);
  if (figdir && !(wrote > 0)) reasons.push('no figure was written');
  return { ok: reasons.length === 0, reasons };
}

/* THE PRE-FLIGHT WALKS THE TREE THE PAGE RECEIVES (Shrike report 901 F2). The picker is
   `<input webkitdirectory>`, which hands the page every file below the staged root, so a one-level
   `readdirSync` left a nested ACC file out of both counts while the page still grouped its night.
   Paths come back relative to the root, sorted, so one staged tree gives one list. The lister stays a
   NAMED const: a function on the `list` property would publish the name `list`. */
const listAccFiles = (root) =>
  fs
    .readdirSync(String(root), { recursive: true })
    .map(String)
    .filter((f) => /Polar_H10.*_ACC\.txt$/i.test(path.basename(f)))
    .sort();

/* THE SAMPLE LIVES IN A HELPER, and that placement is the assertion. `corpus-reads.mjs` blanks a
   body named `verdictSample` before it classifies the tool, so the clearance comes off the REAL
   walk below — a sample at top level would have this tool read as reporting a population over
   names no run enumerates. */
function verdictSample() {
  const sampleAccFiles = () => ['Polar_H10_02849638_20260721194715_ACC.txt', 'Polar_H10_02849638_20260722201512_ACC.txt'];
  const snap = snapshotEntries('(sample)', { list: sampleAccFiles, unit: 'acc-files', at: SAMPLE_AT });
  return populationVerdict(snap, snap, {
    tool: 'tools/resp-acc-headless.mjs',
    evidence: ['tools/resp-acc-headless.mjs'],
    at: SAMPLE_AT,
    commitReason: '--verdict-sample: synthetic acc-files names, no code identity claimed'
  });
}
/* THE LEGS RUN WITH NO BROWSER AND NO CORPUS, because they read the two pure helpers above. They
   sit in front of the corpus refusal so `--selftest` answers in a plain clone. A plant that folds an
   absent cell back to 0 reds leg 2 and leg 4. */
function selftest() {
  let pass = 0;
  const fails = [];
  const ok = (name, cond, got) => {
    if (cond) pass++;
    else fails.push(`${name}${got === undefined ? '' : ` — got ${JSON.stringify(got)}`}`);
  };
  const night = (hours, epochs) => ({ hours, epochs, scored: true });

  ok('a rendered cell reads as its number', numCell('7.4') === 7.4, numCell('7.4'));
  ok('an em-dash cell reads as null', numCell('\u2014') === null, numCell('\u2014'));
  ok('an empty cell reads as null', numCell('') === null, numCell(''));
  ok('an absent cell reads as null', numCell(null) === null, numCell(null));
  ok('a minus sign cell keeps its sign', numCell('\u22120.42') === -0.42, numCell('\u22120.42'));

  const two = publishedSums([night('5.0', '600'), night('\u2014', '\u2014')]);
  ok('a night with no hours cell is not summed as a zero hour night', two.hours === 5, two.hours);
  ok('the hours sum names the nights it covers', two.hoursNights === 1, two.hoursNights);
  ok('the hours sum names the nights it skipped', two.hoursNightsAbsent === 1, two.hoursNightsAbsent);
  ok('the epochs sum skips the absent cell too', two.epochs === 600, two.epochs);
  ok('the epochs sum names its own n', two.epochsNights === 1 && two.epochsNightsAbsent === 1, two);

  const full = publishedSums([night('5.0', '600'), night('6.5', '700')]);
  ok('a complete pair sums both nights', full.hours === 11.5 && full.epochs === 1300, full);
  ok('a complete pair reports no absent night', full.hoursNightsAbsent === 0 && full.epochsNightsAbsent === 0, full);

  const none = publishedSums([night('\u2014', '\u2014')]);
  ok('a cohort whose every cell is absent publishes null, never a zero total', none.hours === null && none.epochs === null, none);
  ok('a null sum still names the nights it could not read', none.hoursNights === 0 && none.hoursNightsAbsent === 1, none);

  const empty = publishedSums([]);
  ok('no scored night publishes null with a zero n', empty.hours === null && empty.hoursNights === 0 && empty.hoursNightsAbsent === 0, empty);

  const rounded = publishedSums([night('1.05', '1'), night('1.05', '1')]);
  ok('the hours sum keeps the published precision', rounded.hours === 2.1, rounded.hours);

  const injected = publishedSums([{ hours: 'x', epochs: 'y' }], () => null);
  ok('an injected reader decides what a cell is worth', injected.hours === null && injected.hoursNightsAbsent === 1, injected);

  const good = producerCommitOf(() => '9e547c13f');
  ok('a commit the reader answers rides with a null reason', good.commit === '9e547c13f' && good.reason === null, good);
  const refused = producerCommitOf(() => {
    throw new Error('not a git repository');
  });
  ok('a refused git names this run\u2019s own reason', refused.commit === null && /not a git repository/.test(refused.reason), refused);
  const blank = producerCommitOf(() => '');
  ok('an empty sha is a refusal, not a commit', blank.commit === null && /empty sha/.test(blank.reason), blank);

  ok('a range cell is not one number', numCell('1\u20132') === null, numCell('1\u20132'));
  ok('a value with its interval is not one number', numCell('0.3 (0.1\u20130.5)') === null, numCell('0.3 (0.1\u20130.5)'));
  ok('a percent cell still reads as its number', numCell('42.5%') === 42.5, numCell('42.5%'));

  const agreed = refMedianOf(1.2, 1.2);
  ok('a median the page states again is published', agreed.value === 1.2 && agreed.refusal === null, agreed);
  const unsaid = refMedianOf(1.2, null);
  ok('a median the page never states is withheld with a reason', unsaid.value === null && /no br\/min number/.test(unsaid.refusal), unsaid);
  const split = refMedianOf(1.2, 1.5);
  ok('a median the page contradicts is withheld with a reason', split.value === null && /disagree/.test(split.refusal), split);
  const noMedian = refMedianOf(null, 1.5);
  ok('no table median publishes nothing and refuses nothing here', noMedian.value === null && noMedian.refusal === null, noMedian);

  const fine = runVerdict({ rows: 5, scored: 2, errs: 0, figdir: null, wrote: 0 });
  ok('rows and a scored night pass', fine.ok && fine.reasons.length === 0, fine);
  const clockOnly = runVerdict({ rows: 5, scored: 0, errs: 0, figdir: null, wrote: 0 });
  ok('clock rows with no scored night fail', !clockOnly.ok && /no scored night/.test(clockOnly.reasons.join()), clockOnly);
  const noTable = runVerdict({ rows: 5, scored: null, errs: 0, figdir: null, wrote: 0 });
  ok('an absent per-night table fails with its own reason', !noTable.ok && /no per-night table/.test(noTable.reasons.join()), noTable);
  const noFig = runVerdict({ rows: 5, scored: 2, errs: 0, figdir: 'out', wrote: 0 });
  ok('a figure run that wrote nothing fails', !noFig.ok && /no figure/.test(noFig.reasons.join()), noFig);
  const errored = runVerdict({ rows: 5, scored: 2, errs: 1, figdir: null, wrote: 0 });
  ok('a console error fails', !errored.ok, errored);
  const noRows = runVerdict({ rows: 0, scored: 2, errs: 0, figdir: null, wrote: 0 });
  ok('no table row fails', !noRows.ok, noRows);

  /* Shrike report 901 F2: a nested ACC file counts, as it does for the page. */
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resp-acc-headless-'));
  try {
    fs.mkdirSync(path.join(tmp, 'h10'));
    fs.writeFileSync(path.join(tmp, 'Polar_H10_AAAA_20260101_000000_ACC.txt'), '');
    fs.writeFileSync(path.join(tmp, 'h10', 'Polar_H10_AAAA_20260102_000000_ACC.txt'), '');
    fs.writeFileSync(path.join(tmp, 'h10', 'Polar_H10_AAAA_20260102_000000_ECG.txt'), '');
    const listed = listAccFiles(tmp);
    ok('the pre-flight counts an ACC file below the staged root', listed.length === 2 && listed.includes(path.join('h10', 'Polar_H10_AAAA_20260102_000000_ACC.txt')), JSON.stringify(listed));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const sample = verdictSample();
  ok('the adoption sample still validates', sample && sample.schema === 'tepna.verdict/1', sample && sample.schema);

  for (const f of fails) console.error(`  \u2717 ${f}`);
  console.log(`${pass} passed, ${fails.length} failed`);
  return fails.length === 0;
}
if (IS_CLI && process.argv.includes('--selftest')) process.exit(selftest() ? 0 : 1);

/* The object ALONE on stdout, because `verdict-adoption` parses it as JSON; the ordinary run prints
   the same object after a human line, which is right for a reader and unparseable for the checker. */
if (IS_CLI && process.argv.includes('--verdict-sample')) {
  console.log(JSON.stringify(verdictSample()));
  process.exit(0);
}

const DIR = process.argv[2];
const uArg = process.argv.indexOf('--url');
/* NO FIXED DEFAULT PORT. Port 8080 belongs to another service on the rig, which answered the page with
   a 404 (board #10418). With no `--url` the tool serves this checkout itself on a port the OS gives;
   the server starts below, after the argument refusals. */
const URL_ARG = uArg > 0 ? process.argv[uArg + 1] : null;
let URL_ = URL_ARG;
let wrote = 0;
let blank = 0;
const fArg = process.argv.indexOf('--figures');
const FIGDIR = fArg > 0 ? process.argv[fArg + 1] : null;
/* The two records are tracked files, so a run from another checkout refuses before the long compute. */
const RECORD_ROOT = FIGDIR ? writeRootOrDie(import.meta.url) : null;

if (!DIR || !fs.existsSync(DIR)) {
  console.error('usage: node tools/resp-acc-headless.mjs <staged-dir> [--url http://host:port]   (no --url: serve this checkout on a free port)');
  console.error('  <staged-dir> needs Polar_H10_*_YYYYMMDD_HHMMSS_ACC.txt + CPAP/YYYYMMDD/*_BRP.edf');
  process.exit(2);
}

/* Playwright is installed `--no-save` by the browser-gates workflow and is absent from a plain clone.
   REFUSE with the install line rather than limping — a "0 nights" run that was actually a missing
   dependency is precisely the false-green this tool exists to close. */
let chromium;
{
  const req = createRequire(import.meta.url);
  /* A WORKTREE HAS NO node_modules — and CLAUDE.md §👥.1 tells every agent to work in one, so plain
     `require('playwright')` fails for exactly the people this tool is for. Fall back to the main
     checkout's copy, located from the shared git dir rather than guessed. */
  const cands = ['playwright'];
  try {
    const { execFileSync } = await import('node:child_process');
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim();
    if (common) cands.push(path.join(path.dirname(common), 'node_modules', 'playwright'));
  } catch {}
  for (const c of cands) {
    try {
      chromium = req(c).chromium;
      if (c !== 'playwright') console.log(`  (playwright resolved from the main checkout: ${c})`);
      break;
    } catch {}
  }
  if (!chromium) {
    console.error('✕ playwright not installed. `npm install --no-save playwright@1.48.0 && npx playwright install --with-deps chromium`');
    process.exit(2);
  }
}

/* ONE RULE, NOT A SECOND COPY. This pre-flight used to run its own `_YYYYMMDD_HHMMSS_` regex — the
   phone-only form — while the page had long since moved to `sessionStamp`, which accepts the capture
   host's separator-less run too. The two disagreed in the same output: "193 ACC file(s), 0 of them
   name-matching" followed three lines later by "grouped 188 night(s)". A confident, wrong pre-flight
   is worse than none, because it tells a reader the corpus is unanalysable when it is not — which is
   the conclusion MOTIONDEX-RESPIRATORY-RATE §11 had to correct at corpus scale. */
const stampOf = (() => {
  try {
    const src = fs.readFileSync(path.join(REPO, 'resp-acc-analysis.js'), 'utf8');
    const sb = { console };
    sb.window = sb;
    sb.self = sb;
    sb.globalThis = sb;
    vm.createContext(sb);
    vm.runInContext(src, sb, { filename: 'resp-acc-analysis.js' });
    const A = sb.RespAccAnalysis;
    if (A && typeof A.sessionStamp === 'function') return (n) => A.sessionStamp(n);
  } catch {}
  return null;
})();
/* The pre-flight publishes the population it walked. The existence guard above answers ENOENT only,
   so a staged directory present and unreadable (EACCES) reached this bare `readdirSync` and would
   have thrown with no named reason — and a `catch` there would have read as an empty corpus, which
   is the ∅ swallow. The snapshot names the errno instead. */
const POP = { list: listAccFiles, unit: 'acc-files' };
const popBefore = snapshotEntries(DIR, POP);
if (!popBefore.ok) {
  console.error(`✕ resp-acc-headless: ${popBefore.reason} — ${DIR}`);
  process.exit(2);
}
const acc = popBefore.members;
console.log(`▸ staged dir: ${DIR}`);
if (!stampOf) {
  /* FAIL LOUD, NOT OPEN. If the shared parser cannot be loaded, this tool must not fall back to a
     private regex — that is how the two copies diverged in the first place. */
  console.log(`  ${acc.length} ACC file(s) · ⚠ could not load RespAccAnalysis.sessionStamp — pre-flight SKIPPED, not guessed`);
} else {
  const dated = acc.filter((f) => stampOf(f) != null);
  console.log(`  ${acc.length} ACC file(s), ${dated.length} of them carrying a session stamp the page can read`);
  if (acc.length && !dated.length) console.log('  ⚠ none carry a recognisable stamp — expected _YYYYMMDD_HHMMSS_ACC.txt (phone) or _YYYYMMDDHHMMSS_ACC.txt (capture host)');
}

const population = populationVerdict(popBefore, snapshotEntries(DIR, POP), {
  tool: 'tools/resp-acc-headless.mjs',
  evidence: ['tools/resp-acc-headless.mjs']
});
console.log(`  population: ${population.population.checked} H10 ACC file(s) under ${DIR}; the page receives the ` + 'whole folder, so its own night grouping decides what it analyses.');
console.log(`POPULATION ${JSON.stringify(population)}`);

const served = URL_ARG ? null : await serveRepo();
if (served) URL_ = served.base;
const b = await launch(chromium);
const p = await b.newPage();
const errs = [];
p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
p.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
{
  const pageUrl = URL_ + '/resp-acc-analysis.html';
  const refusal = refuseForeignPage(await p.goto(pageUrl, { waitUntil: 'load', timeout: 120000 }), pageUrl);
  if (refusal) {
    console.error('resp-acc-headless: REFUSED — ' + refusal);
    await b.close();
    process.exit(2);
  }
}
await p.setInputFiles('#folderInput', path.resolve(DIR));
// `run()` is async over every night; the status line stops saying "processing"/"night N of M" when done.
await p.waitForFunction(
  () => {
    const s = document.querySelector('#status');
    return s && !/processing|night \d+ of/i.test(s.textContent);
  },
  null,
  { timeout: 3600000 }
);

const txt = async (sel) => p.$eval(sel, (e) => e.textContent.trim()).catch(() => null);
console.log('\n▸ STATUS  ' + (await txt('#status')));
const log = (await txt('#log')) || '';
console.log('▸ LOG');
for (const line of log.split('\n')) console.log('    ' + line);
for (const id of ['refSummary', 'driftSummary']) {
  const t = await txt('#' + id);
  if (t) console.log(`▸ ${id}\n    ${t}`);
}
/* Dump every rendered table. The agreement row — MAE / CI / bias / RMSE / LoA / r — has no
   element id, so before this it was visible on screen and nowhere in a run's output. A sweep that
   cannot print its own headline statistic cannot be re-derived by anyone else, which is the
   PAPERS-ROADMAP §5.2 requirement; MOTIONDEX-RESPIRATORY-RATE-FOLLOWUPS §5 needed it to report the
   RR_WIN_SEC curve. Read straight off the DOM, so there is no second formatting of the numbers. */
const tables = await p.evaluate(() => {
  const out = [];
  document.querySelectorAll('table').forEach((t, i) => {
    const cap = ((t.previousElementSibling && t.previousElementSibling.textContent) || '').trim().slice(0, 90);
    out.push('TABLE ' + i + ' :: ' + cap);
    t.querySelectorAll('tr').forEach((r) => {
      out.push('  ' + [...r.children].map((c) => c.textContent.trim()).join(' | '));
    });
  });
  return out.join('\n');
});
console.log('\n▸ TABLES\n' + tables);
const rows = await p.evaluate(() => document.querySelectorAll('table tbody tr').length);
console.log(`\n▸ ${rows} table row(s) rendered · ${errs.length} console error(s)`);
for (const e of errs.slice(0, 5)) console.log('    ✕ ' + e);

/* COHORT MANIFEST — the NIGHT SET behind the n, written beside the figures.
   `2026-09-02-papers-cohort-never-recorded`: a published n cannot be checked because the night set it
   was computed over was never recorded, and that — not a transcription error — is how one quantity
   comes to have two published values. Four sources were checked and none names the cohort; the
   generating commit says "all 26 nights scored, 18,856 epochs", which is a COUNT, never a SET.

   Every night appears with the stage it reached, so an n is checkable in both directions: which nights
   produced it, and which were dropped and where. STAGED is read from the input directory rather than
   from the page, because a night the picker never ingested is invisible to every DOM query — that
   silent drop is the failure this manifest exists to make visible (`grouped 49` from `staged 50` is a
   fact no table on the page states).

   ⚠️ THE INCLUSION RULE IS QUOTED FROM THE PAGE, NEVER RESTATED HERE. Paraphrasing "coverage floor,
   lock gate, head/tail trim" into this file would create a second statement of the rule that drifts
   from the one that actually gated the run — the same reason the figures are read off the live canvas
   instead of being re-plotted. `#driftSummary` / `#refSummary` / `#status` carry the page's own words
   and go in verbatim.

   ⚠️ A cohort-recorded n is NOT comparable to a cohort-less one, so `schema` is stamped and the
   published 18,856 / 19,193 must not be printed beside a manifest-backed number as though they were
   the same measurement (the row says this explicitly; see `2026-09-05-respacc-epochs-predate-alignment-fix`). */
const dom = await p.evaluate(() => {
  const tableWhose = (needle) => {
    for (const t of document.querySelectorAll('table')) {
      const cap = ((t.previousElementSibling && t.previousElementSibling.textContent) || '').trim();
      if (cap.includes(needle)) return t;
    }
    return null;
  };
  const grid = (t) => (t ? [...t.querySelectorAll('tr')].map((r) => [...r.children].map((c) => c.textContent.trim())) : []);
  const asObjects = (rowsIn) => {
    if (rowsIn.length < 2) return [];
    const head = rowsIn[0];
    return rowsIn.slice(1).map((r) => Object.fromEntries(r.map((v, i) => [head[i] || 'col' + i, v])));
  };
  const say = (id) => {
    const e = document.getElementById(id);
    return e ? e.textContent.trim() : null;
  };
  return {
    clock: asObjects(grid(tableWhose('Offset recovered by cross-correlating'))),
    scored: asObjects(grid(tableWhose('Per-night breakdown'))),
    scoredTable: Boolean(tableWhose('Per-night breakdown')),
    /* additive 2026-11-30 — the reference self-noise table of `papers/cpap-flow-reference.html` §3.1.
       The page renders it; nothing here recomputes a breath. */
    ref: asObjects(grid(tableWhose('Two independent estimators derived from the same flow signal'))),
    status: say('status'),
    refSummary: say('refSummary'),
    driftSummary: say('driftSummary')
  };
});
/* Counted on every run, so the exit sees a run that scored nothing (Shrike report 670 S3). */
const scoredCount = dom.scoredTable ? dom.scored.map((r) => r.Night).filter(Boolean).length : null;

if (FIGDIR) {
  const stagedAcc = listAccFiles(DIR);
  const scoredNights = dom.scored.map((r) => r.Night).filter(Boolean);
  const manifest = {
    schema: 'tepna.resp-acc-cohort/1',
    generatedAt: new Date().toISOString(),
    stagedDir: path.resolve(DIR),
    inclusionRuleVerbatim: {
      note: 'quoted from the page that gated this run; never restated by the harness',
      status: dom.status,
      refSummary: dom.refSummary,
      driftSummary: dom.driftSummary
    },
    counts: {
      stagedAccFiles: stagedAcc.length,
      inClockTable: dom.clock.length,
      scoredNights: scoredNights.length
    },
    stagedAccFiles: stagedAcc,
    nights: dom.clock.map((r) => {
      const night = r.Night || '';
      const hit = dom.scored.find((s) => s.Night === night);
      return {
        night,
        verdict: r.verdict || null,
        scored: !!hit,
        hours: hit ? hit.hours : null,
        epochs: hit ? hit.epochs : null,
        /* additive 2026-09-22 — the per-night agreement columns the page renders beside hours/epochs, so
           the paper's section-5 range ("per-night bias …") can be a sourced CLAIM instead of prose read
           off a screen (residue 2026-09-20-respacc-cohort-description-survived-correction) */
        mae: hit && hit.MAE != null ? hit.MAE : null,
        bias: hit && hit.bias != null ? hit.bias : null,
        within2: hit && hit['\u22642 brpm'] != null ? hit['\u22642 brpm'] : null,
        r: hit && hit.r != null ? hit.r : null
      };
    }),
    scoredNights
  };
  fs.mkdirSync(FIGDIR, { recursive: true });
  fs.writeFileSync(path.join(FIGDIR, 'cohort-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  /* PUBLISHED-NUMBER RECORD (tepna.published-number-record/1) — the cohort numbers the paper's prose states,
     at the precision it states them, so every one is a `CLAIM … FROM analysis/published-numbers/<this>#claims/<key>`
     the table-provenance gate compares. Derived from the SAME dom tables as the manifest; nothing hand-typed. */
  const producerCommit = producerCommitOf();
  const scoredRows = manifest.nights.filter((n) => n.scored);
  const sums = publishedSums(scoredRows);
  if (sums.hoursNightsAbsent || sums.epochsNightsAbsent)
    console.log(`  ⊘ ABSENT CELL: ${sums.hoursNightsAbsent} scored night(s) carry no hours cell and ${sums.epochsNightsAbsent} carry no epochs cell; the published sums skip them and name their n`);
  const biases = scoredRows.map((n) => numCell(n.bias)).filter((v) => v != null);
  const maes = scoredRows.map((n) => numCell(n.mae)).filter((v) => v != null);
  // the paper's median: the mean of the two middle values when n is even (14 scored nights)
  const med = (a) => {
    const s = [...a].sort((x, y) => x - y);
    if (!s.length) return null;
    return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  };
  const day = manifest.generatedAt.slice(0, 10);
  const record = {
    schema: 'tepna.published-number-record/1',
    producer: 'tools/resp-acc-headless.mjs',
    producerCommit: producerCommit.commit,
    producerCommitReason: producerCommit.reason,
    producerCommitNote: PRODUCER_COMMIT_NOTE,
    /* THE INVOCATION IS A REPRODUCTION INSTRUCTION, SO IT MUST NAME A PATH A READER CAN TYPE. A
       `--figures` directory outside the checkout came out as `../../../tmp/...`, which is a path
       relative to a tree the reader does not have. An outside directory is now ABSOLUTE and an inside
       one stays repo-relative (2026-11-30). */
    /* The invocation names `--url` only when the run was given one. A run with no `--url` served this
       checkout on a port the OS gave (`repo-origin.mjs`), and that port is not a reproduction step:
       the same command gets a new one. */
    invocation: `node tools/resp-acc-headless.mjs <staged-dir>${URL_ARG ? ` --url ${URL_ARG}` : ''} --figures ${FIGDIR.startsWith(REPO + path.sep) ? path.relative(REPO, FIGDIR) : path.resolve(FIGDIR)}`,
    generated: day,
    inputs: {
      path: path.resolve(DIR),
      committed: false,
      files: stagedAcc.length,
      digest: null,
      note: 'the staged ACC + CPAP corpus is gitignored (real recordings); the cohort manifest beside this record lists every staged file and every night verdict'
    },
    publishedIn: 'papers/acc-respiratory-rate.html (cohort description re-cut, correction block)',
    claims: {
      note: 'values EXACTLY as the prose states them, so CLAIM … FROM … #claims/<key> compares equal',
      pairedNights: manifest.counts.inClockTable,
      scoredNights: manifest.counts.scoredNights,
      stagedAccFiles: manifest.counts.stagedAccFiles,
      ...sums,
      perNightBiasMin: biases.length ? +Math.min(...biases).toFixed(2) : null,
      perNightBiasMax: biases.length ? +Math.max(...biases).toFixed(2) : null,
      perNightMaeMin: maes.length ? +Math.min(...maes).toFixed(2) : null,
      perNightMaeMax: maes.length ? +Math.max(...maes).toFixed(2) : null,
      perNightMaeMedian: maes.length ? +med(maes).toFixed(2) : null
    },
    /* POOLED FIGURES AND COUNTS ONLY — never a per-night row. The owner ruled (2026-09-24) that
       per-night values stay off the public repo, because a night here is one of the owner's own sleep
       recordings. `tools/sigma-corpus-headless.mjs` and `tools/tch-reference-record.mjs` hold the same
       shape, and `tools/record-privacy.mjs` now gates it. The verdict MIX names no night, so it stays:
       it is the only part of the table a reader needs to size the cohort. */
    result: {
      note: 'pooled over the scored nights; the per-night table stays off the repo (owner ruling 2026-09-24)',
      scoredPooled: {
        nights: scoredRows.length,
        within2Median: med(scoredRows.map((r) => Number.parseFloat(r.within2)).filter((v) => Number.isFinite(v))),
        rMedian: med(scoredRows.map((r) => Number.parseFloat(r.r)).filter((v) => Number.isFinite(v)))
      },
      verdictMix: scoredRows.reduce((acc, r) => {
        acc[r.verdict] = (acc[r.verdict] ?? 0) + 1; // absence-ok: a tally of verdict strings starts at zero
        return acc;
      }, {}),
      /* The digest pins WHICH nights this record speaks for without publishing one of them. */
      nightSetDigest: {
        digest: scoredRows.length
          ? createHash('sha256')
              .update(
                scoredRows
                  .map((r) => String(r.night || ''))
                  .sort()
                  .join('\u0000')
              )
              .digest('hex')
              .slice(0, 12)
          : null,
        note: 'sha256[0:12] over the sorted night labels — it pins the POPULATION, not the bytes'
      }
    }
  };
  const recDir = path.join(RECORD_ROOT, 'analysis', 'published-numbers');
  fs.mkdirSync(recDir, { recursive: true });
  const recPath = path.join(recDir, `acc-resp-cohort-${day}.json`);
  fs.writeFileSync(recPath, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`▸ RECORD → ${recPath}`);
  /* ── THE SIBLING PAPER'S RECORD (2026-11-30) ──────────────────────────────────────────────────────
     `papers/cpap-flow-reference.html` publishes §3.1's reference self-noise and §3.2's drift fit, and
     this tool wrote NEITHER into a record. The cohort record above carries the companion paper's
     agreement numbers only, and the page's two summary sentences reached the manifest as PROSE
     (`inclusionRuleVerbatim`), which a `CLAIM … FROM <json>#<pointer>` cannot read. So that paper stayed
     in the grandfathered set of `tools/paper-claim-marker-baseline.json`.

     Both halves read the SAME dom the manifest reads. The self-noise numbers are the rendered TABLE,
     and the median is recomputed here and CHECKED against the page's own `#refSummary` sentence — two
     spellings of one number, where a disagreement REFUSES instead of choosing one. The drift fit lives
     only in the `#driftSummary` sentence, so a strict regex reads it and refuses on no match: `null`
     plus the page's own words, never a number this file invented. A corpus with too few locks prints
     "Too few locks to fit a drift model", and that is an ABSENCE the record states as one (CLAUDE.md §∅). */
  const refRows = dom.ref || [];
  const refMaes = refRows.map((r) => numCell(r['MAE med-vs-count'])).filter((v) => v != null);
  const refMedian = refMaes.length ? +med(refMaes).toFixed(2) : null;
  const refSaid = (() => {
    const m = /([\d.]+)\s*br\/min/.exec(dom.refSummary || '');
    return m ? parseFloat(m[1]) : null;
  })();
  const refPublished = refMedianOf(refMedian, refSaid);
  const driftM = /Drift fit on\s+(\d+)\s+confidently-locked nights?:\s*([+−-]?[\d.]+)\s*s\/day,\s*residual SD\s*([+−-]?[\d.]+)\s*s\s*\(max\s*([+−-]?[\d.]+)/.exec(dom.driftSummary || '');
  const sign = (v) => parseFloat(String(v).replace('−', '-'));
  /* additive 2026-12-12 — the night-level bootstrap interval of the slope, which the page states as its
     LAST sentence. Its own regex and its own refusal: a page that fitted a slope and printed no interval
     gives a null interval beside a real slope, never a slope that reads as certain. */
  const bootM = /Slope 95 % night-level bootstrap interval:\s*([+−-]?[\d.]+)\s*to\s*([+−-]?[\d.]+)\s*s\/day\s*\((\d+) usable of (\d+) resamples of (\d+) nights\)/.exec(dom.driftSummary || '');
  const refBreaths = refRows.map((r) => numCell(r.breaths)).filter((v) => v != null);
  const refRs = refRows.map((r) => numCell(r.r)).filter((v) => v != null);
  const clockRows = dom.clock || [];
  const clockAbsDeltas = clockRows
    .map((r) => numCell(r['\u0394 (s)']))
    .filter((v) => v != null)
    .map((v) => Math.abs(v));
  const clockPeakRs = clockRows.map((r) => numCell(r['peak |r|'])).filter((v) => v != null);
  /* The digest pins WHICH nights this record speaks for without publishing one of them. */
  const nightDigest = (() => {
    const labels = [...refRows, ...clockRows]
      .map((r) => String(r.Night || ''))
      .filter(Boolean)
      .sort();
    if (!labels.length) return null;
    return createHash('sha256').update(labels.join('\u0000')).digest('hex').slice(0, 12);
  })();
  const refusals = [];
  if (!refRows.length) refusals.push('the reference self-noise table rendered no row, so no self-noise number is reported');
  if (refPublished.refusal) refusals.push(refPublished.refusal);
  if (!driftM) refusals.push(`#driftSummary did not match the drift-fit sentence, so every drift number is null — the page said: ${dom.driftSummary}`);
  if (driftM && !bootM) refusals.push('#driftSummary stated a slope and no bootstrap interval, so the interval is null');
  const cpapRecord = {
    schema: 'tepna.published-number-record/1',
    producer: 'tools/resp-acc-headless.mjs',
    producerCommit: record.producerCommit,
    producerCommitReason: record.producerCommitReason,
    producerCommitNote: PRODUCER_COMMIT_NOTE,
    invocation: record.invocation,
    generated: day,
    /* Its own note, not the cohort record's: that one points a reader at a per-night manifest, and
       this record publishes no night. The population lives in `result.nightSetDigest`. */
    inputs: {
      ...record.inputs,
      note: 'the staged ACC + CPAP corpus is gitignored (real overnight recordings, never committed and never fetched by the suite); this record publishes pooled figures and a population digest, and names no night'
    },
    publishedIn: 'papers/cpap-flow-reference.html §3.1 (reference self-noise) and §3.2 (drift fit)',
    deterministic: 'the page draws no random number, so one staged tree gives one table',
    population: {
      stagedAccFiles: manifest.counts.stagedAccFiles,
      nightsInRefTable: refRows.length,
      nightsInClockTable: manifest.counts.inClockTable,
      note: 'the ref table holds one row per night that produced a usable reference; the clock table holds one row per night the page locked or tried to lock'
    },
    refusals,
    claims: {
      note: 'read off the page, at the precision the page renders, so CLAIM … FROM … #claims/<key> compares equal',
      refNights: refRows.length,
      refMedianMae: refPublished.value,
      refMaeMin: refMaes.length ? +Math.min(...refMaes).toFixed(2) : null,
      refMaeMax: refMaes.length ? +Math.max(...refMaes).toFixed(2) : null,
      driftNights: driftM ? parseInt(driftM[1], 10) : null,
      driftSlopePerDay: driftM ? sign(driftM[2]) : null,
      driftResidSD: driftM ? sign(driftM[3]) : null,
      driftResidMax: driftM ? sign(driftM[4]) : null,
      driftSlopeCiLo: bootM ? sign(bootM[1]) : null,
      driftSlopeCiHi: bootM ? sign(bootM[2]) : null,
      driftBootUsable: bootM ? parseInt(bootM[3], 10) : null,
      driftBootIters: bootM ? parseInt(bootM[4], 10) : null
    },
    /* ── POOLED ONLY, and this is a RULE, not a preference ──────────────────────────────────────
       Owner ruling 2026-09-24: per-night values stay OFF the public repo. A night here is one of the
       owner's own sleep recordings, and `Night` keys it by its capture stamp, so a row is dated
       personal data. The first draft of this record published 49 self-noise rows and 49 clock rows.
       `tools/sigma-corpus-headless.mjs` and `tools/tch-reference-record.mjs` already hold the
       compliant shape: counts and pooled figures, with a digest that pins the POPULATION and names
       no night. The paper itself renders no per-night table, so nothing here is published elsewhere.
       The two summary sentences stay verbatim because each is already pooled over every night. */
    result: {
      note: 'pooled figures only — owner ruling 2026-09-24 keeps per-night rows off the public repo',
      refSummaryVerbatim: dom.refSummary,
      driftSummaryVerbatim: dom.driftSummary,
      selfNoisePooled: {
        nights: refRows.length,
        maeMin: refMaes.length ? +Math.min(...refMaes).toFixed(2) : null,
        maeMedian: refMedian,
        maeMax: refMaes.length ? +Math.max(...refMaes).toFixed(2) : null,
        breathsTotal: refBreaths.length ? refBreaths.reduce((a, b) => a + b, 0) : null,
        rMedian: refRs.length ? +med(refRs).toFixed(3) : null
      },
      clockPooled: {
        nights: clockRows.length,
        absDeltaMedian: clockAbsDeltas.length ? +med(clockAbsDeltas).toFixed(1) : null,
        absDeltaMax: clockAbsDeltas.length ? +Math.max(...clockAbsDeltas).toFixed(1) : null,
        peakRMedian: clockPeakRs.length ? +med(clockPeakRs).toFixed(2) : null
      },
      nightSetDigest: {
        digest: nightDigest,
        note: 'sha256[0:12] over the sorted night labels of the two tables. It pins the POPULATION this record claims and names no night. It does NOT pin the bytes inside a capture, so a re-written recording is invisible to it — re-run the producer to resolve that.'
      }
    }
  };
  const cpapPath = path.join(recDir, `cpap-flow-reference-${day}.json`);
  fs.writeFileSync(cpapPath, `${JSON.stringify(cpapRecord, null, 2)}\n`);
  console.log(`▸ RECORD → ${cpapPath}`);
  for (const r of refusals) console.log(`    ⚠ ${r}`);

  console.log(
    `\n▸ COHORT → ${path.join(FIGDIR, 'cohort-manifest.json')}` +
      `\n    staged ${manifest.counts.stagedAccFiles} ACC file(s) · ${manifest.counts.inClockTable} night(s) in the clock table · ${manifest.counts.scoredNights} scored`
  );
}

/* FIGURES — read off the LIVE canvases, never re-plotted here. The names match the page's own
   download buttons (resp-acc-analysis-app.js), so what a run writes is what a human clicking Save
   would get. A canvas that never drew is reported as SKIPPED with its id, never written as a blank
   PNG: an empty figure in papers/figures/ is indistinguishable from a real one at a glance, and this
   corpus can legitimately produce a page with no confident locks to plot. */
if (FIGDIR) {
  const FIGS = [
    ['figBA', 'acc-resp-bland-altman.png'],
    ['figCov', 'acc-resp-coverage.png'],
    ['figNights', 'acc-resp-per-night.png'],
    /* THE SIBLING PAPER'S TWO (residue 2026-09-20-sibling-papers-have-no-figure-source). Same page,
       same run, same live canvases — `papers/cpap-flow-reference.html` §3.1 and §3.2 were plotted as
       tables only, so the paper carried zero images while its own status line said it stays a DRAFT
       until figures are emitted here. The third sibling, `papers/effort-typing-null.html`, is NOT in
       this list and owes nothing: it is a negative result with two tables and no figure reference in
       its text — see this tool's header note. */
    ['figRefFloor', 'cpap-reference-self-noise.png'],
    ['figDrift', 'cpap-clock-drift.png'],
    /* additive 2026-12-12 — the bootstrap distribution of the drift slope. It is the ONE figure of this
       page that `papers/cpap-flow-reference.html` embeds: it is an aggregate over nights. The two above
       draw one mark for each night, and the owner ruling of 2026-09-24 keeps per-night values off the
       public repo, so they stay a local view. */
    ['figDriftBoot', 'cpap-drift-slope-bootstrap.png']
  ];
  fs.mkdirSync(FIGDIR, { recursive: true });
  console.log('\n▸ FIGURES → ' + FIGDIR);
  for (const [id, name] of FIGS) {
    const shot = await p.evaluate((cid) => {
      const c = document.getElementById(cid);
      if (!c || !c.width || !c.height) return null;
      // A canvas that was sized but never painted is uniformly transparent; treat that as "no figure"
      // rather than writing an empty PNG that reads as a result.
      const ctx = c.getContext('2d');
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let painted = false;
      for (let i = 3; i < d.length; i += 4) {
        if (d[i] !== 0) {
          painted = true;
          break;
        }
      }
      return painted ? { url: c.toDataURL('image/png'), w: c.width, h: c.height } : null;
    }, id);
    if (!shot) {
      console.log(`    ⊘ ${name} — #${id} drew nothing (no figure written)`);
      blank++;
      continue;
    }
    const buf = Buffer.from(shot.url.split(',')[1], 'base64');
    fs.writeFileSync(path.join(FIGDIR, name), buf);
    wrote++;
    console.log(`    ✓ ${name}  ${shot.w}x${shot.h}  ${(buf.length / 1024).toFixed(0)} KB`);
  }
}

await b.close();

/* 🔴 A RUN THAT WROTE NO FIGURE IS NOT A PASS, and `rows > 0` could not see that. Measured on the full
   79-night corpus: three `drew nothing` lines, an EMPTY `--figures` directory, 564 table rows, and
   EXIT=0 — because the guard counted TABLE ROWS while the thing that failed was the RENDER. A caller
   could not distinguish "the corpus produced no scoreable night" from "the run worked", by exit code or
   by the presence of output, so an unattended invocation reads a total non-result as success.
   The verdict is now stated in words as well as in the exit code: a count that is only a number is what
   let this pass unread for a corpus run. Refusing to score off-model nights stays correct — what was
   wrong was reporting that refusal as success. */
if (FIGDIR) {
  console.log(`\n  FIGURES: ${wrote} written, ${blank} blank of ${wrote + blank} canvas(es) → ${FIGDIR}`);
  if (!wrote) console.log('  ⊘ NO FIGURE WAS WRITTEN — this run produced no scoreable output. Reporting FAILURE.');
}
console.log(`  TABLE: ${rows} row(s)${errs.length ? `  ·  ${errs.length} console error(s)` : ''}`);
console.log(`  SCORED: ${scoredCount == null ? 'no per-night table' : `${scoredCount} night(s)`}`);
const run = runVerdict({ rows, scored: scoredCount, errs: errs.length, figdir: FIGDIR, wrote });
for (const r of run.reasons) console.log(`  \u2298 ${r} \u2014 reporting FAILURE.`);
process.exit(run.ok ? 0 : 1);
