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
 * ═══════════════════════════════════════════════════════════════════════════════════════════ */
import fs from 'node:fs';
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

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* `--url` and `--figures` are read by index, so a mistyped third flag becomes neither, and a mistyped
   FIRST token becomes the staged directory. Both are refused here. */
/* The refusal must fire for the CLI ONLY. `process.argv` belongs to whoever is running, so a
   module-level refusal reads the IMPORTER's arguments — measured: the suite's `--jobs=auto`
   reached dual-clock-rate's guard through `await import()` and reded step 14 of 40. */
const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI) refuseUnknownArgvOrExit(process.argv.slice(2), { valued: ['--url', '--figures'], boolean: ['--verdict-sample'], positional: true }, { tool: 'resp-acc-headless' });
const SAMPLE_AT = '2026-10-28T00:00:00Z';

/* THE ADOPTION SAMPLE prints the object ALONE, because `verdict-adoption` parses this stdout as
   JSON — the ordinary run prints the same object after a human line, which is right for a reader
   and unparseable for the checker. The names are synthetic and no commit identity is claimed, which
   is what `commitReason` says rather than a sha that would imply the sample was measured. */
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
const listAccFiles = (root) => fs.readdirSync(String(root)).filter((f) => /Polar_H10.*_ACC\.txt$/i.test(f));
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
if (FIGDIR) {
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
      /* additive 2026-11-30 — the reference self-noise table of `papers/cpap-flow-reference.html` §3.1.
         The page renders it; nothing here recomputes a breath. */
      ref: asObjects(grid(tableWhose('Two independent estimators derived from the same flow signal'))),
      status: say('status'),
      refSummary: say('refSummary'),
      driftSummary: say('driftSummary')
    };
  });

  const stagedAcc = fs
    .readdirSync(DIR)
    .filter((f) => /Polar_H10.*_ACC\.txt$/i.test(f))
    .sort();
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
  const num = (v) => {
    const x = parseFloat(
      String(v == null ? '' : v)
        .replace(/[^0-9.+\u2212-]/g, '')
        .replace('\u2212', '-')
    );
    return Number.isFinite(x) ? x : null;
  };
  const scoredRows = manifest.nights.filter((n) => n.scored);
  const hoursSum = scoredRows.reduce((a, n) => a + (num(n.hours) || 0), 0);
  const epochsSum = scoredRows.reduce((a, n) => a + (num(n.epochs) || 0), 0);
  const biases = scoredRows.map((n) => num(n.bias)).filter((v) => v != null);
  const maes = scoredRows.map((n) => num(n.mae)).filter((v) => v != null);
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
    producerCommit: (() => {
      try {
        return createRequire(import.meta.url)('node:child_process')
          .execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
          .trim();
      } catch {
        return null;
      }
    })(),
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
      hours: +hoursSum.toFixed(1),
      epochs: epochsSum,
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
  const recDir = path.join(REPO, 'analysis', 'published-numbers');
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
  const refMaes = refRows.map((r) => num(r['MAE med-vs-count'])).filter((v) => v != null);
  const refMedian = refMaes.length ? +med(refMaes).toFixed(2) : null;
  const refSaid = (() => {
    const m = /([\d.]+)\s*br\/min/.exec(dom.refSummary || '');
    return m ? parseFloat(m[1]) : null;
  })();
  const refDisagrees = refMedian != null && refSaid != null && Math.abs(refMedian - refSaid) > 0.005;
  const driftM = /Drift fit on\s+(\d+)\s+confidently-locked nights?:\s*([+−-]?[\d.]+)\s*s\/day,\s*residual SD\s*([+−-]?[\d.]+)\s*s\s*\(max\s*([+−-]?[\d.]+)/.exec(dom.driftSummary || '');
  const sign = (v) => parseFloat(String(v).replace('−', '-'));
  const refBreaths = refRows.map((r) => num(r.breaths)).filter((v) => v != null);
  const refRs = refRows.map((r) => num(r.r)).filter((v) => v != null);
  const clockRows = dom.clock || [];
  const clockAbsDeltas = clockRows
    .map((r) => num(r['\u0394 (s)']))
    .filter((v) => v != null)
    .map((v) => Math.abs(v));
  const clockPeakRs = clockRows.map((r) => num(r['peak |r|'])).filter((v) => v != null);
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
  if (refDisagrees) refusals.push(`the median of the rendered table (${refMedian}) and the page's own #refSummary (${refSaid}) disagree, so refMedianMae is withheld`);
  if (!driftM) refusals.push(`#driftSummary did not match the drift-fit sentence, so every drift number is null — the page said: ${dom.driftSummary}`);
  const cpapRecord = {
    schema: 'tepna.published-number-record/1',
    producer: 'tools/resp-acc-headless.mjs',
    producerCommit: record.producerCommit,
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
      refMedianMae: refDisagrees ? null : refMedian,
      refMaeMin: refMaes.length ? +Math.min(...refMaes).toFixed(2) : null,
      refMaeMax: refMaes.length ? +Math.max(...refMaes).toFixed(2) : null,
      driftNights: driftM ? parseInt(driftM[1], 10) : null,
      driftSlopePerDay: driftM ? sign(driftM[2]) : null,
      driftResidSD: driftM ? sign(driftM[3]) : null,
      driftResidMax: driftM ? sign(driftM[4]) : null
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
    ['figDrift', 'cpap-clock-drift.png']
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
const okRun = rows > 0 && !errs.length && (!FIGDIR || wrote > 0);
process.exit(okRun ? 0 : 1);
