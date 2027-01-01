#!/usr/bin/env node
/*
 * tools/built-page-age.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * AN ALARM FOR BUILT PAGES THAT STAY OLDER THAN THEIR SOURCE (board #32138).
 *
 * A source PR carries no built page. The walker rebuilds the pages in a PR of its own, at most once in
 * 180 minutes, so a page is a little old most of the time and that is the design. When that build is
 * late or fails, the walker writes it to its log only, and no person sees it. This tool reads the age.
 *
 * THE QUESTION, for each page: how old is the oldest merged source change that the page does not hold?
 *
 * THE METHOD IS THE CONTENT, never a date. The tool builds the page in memory from the source at a
 * commit of main, with the build engine of that same commit, and compares the bytes with the committed
 * page. It walks back over the first-parent commits that touch an input of the page, until one builds
 * exactly the committed bytes. That commit is what the page holds. The next commit after it is the
 * oldest change that the page does not hold, and its age is the time since its merge. A change that a
 * later commit takes back leaves no difference, so it is no old page.
 *
 * IT READS GIT OBJECTS ONLY: no checkout, no working file, no signal file. It builds nothing on disk,
 * merges nothing and changes no label. `--post` fetches `origin main`, writes ONE state file in the
 * shared git directory, and posts to thread 8.
 *
 * THE WRITE READING (§3 of `WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md`). The state file lives in the git
 * directory that all checkouts share, so a run from any checkout reads and writes the same cases. No
 * tracked file is written, so there is no checkout to write to by mistake.
 *
 * ONE CASE IS ONE PAGE OVER THE LIMIT. A page that passes 6 hours opens a case, and one note names all
 * pages that passed in this run. The end of a case is one more note. An open case that this run could
 * not read stays open: an unread page is not a repaired page.
 *
 * NOT READ, and each run says so: the served copies in `docs/`, the analysis pages of
 * `tools/build-analysis.mjs` and `docs/TOOLS-INDEX.md`. The same walker PR rebuilds them.
 *
 * Run:  node tools/built-page-age.mjs              read the local origin/main, print, write nothing
 *       node tools/built-page-age.mjs --json       the same as one tepna.verdict/1 object
 *       node tools/built-page-age.mjs --ref <rev>  read a different commit as main
 *       node tools/built-page-age.mjs --post       fetch, read, post what changed, keep the state
 *       node tools/built-page-age.mjs --selftest   made-up pages in a temporary repository
 *
 * Exit: 0 = no page is over the limit · 1 = a page is over the limit, or a self-test leg failed ·
 *       2 = it could not look (no ref, a page it could not read, a state file it could not read, a post
 *       that did not land), or a flag it does not know. An unread page outranks a finding, because the
 *       finding is in the note and the unread page is in nothing else.
 * `--post` never exits 1 for a finding: the note carries it, so a run that read all pages exits 0. Node
 *       itself exits 1 when a module does not load, and the service must see that as a failed run
 *       (Tern, board #32144).
 *
 * THE RUN HAS A TIME LIMIT OF ITS OWN. A page that no commit builds costs one build for each change in
 * its history. All pages get a short walk first, and only then a long one, so such a page cannot take
 * the time of an old page beside it. A page that the time did not reach is unread, with that reason.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { withoutCallerGitEnv } from './git-env.mjs';
import { resolveStatePath } from './mutation-map.mjs';
import { DEFAULT_EMITS_TIMEOUT_MS } from './verdict-adoption.mjs';

const Verdict = createRequire(import.meta.url)('../verdict.js');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SELF = 'tools/built-page-age.mjs';

export const LIMIT_MS = 6 * 3600 * 1000;
/** A page whose source is not in this many changes of its inputs is unread, never fresh and never old. */
export const WALK_MAX = 300;
/** The first walk of each page. The pages that it does not settle get the long walk after all others. */
export const WALK_FIRST = 15;
/** The time for all reads of one run. `verdict-adoption` waits DEFAULT_EMITS_TIMEOUT_MS (2 min) for the
 *  object of `--json`. So this is shorter, with time for the build that runs at the limit: a slow run says
 *  SHORTFALL there, and a longer limit says nothing. The service allows 8 min: this, a fetch and one slow
 *  git call of 2 min each, and 30 s for the post. */
export const BUDGET_MS = 90 * 1000;
/** A merge stamp may lead this clock a little. More than this, and an age is not a measurement. */
export const CLOCK_SLACK_MS = 5 * 60 * 1000;
const GIT_TIMEOUT_MS = 120 * 1000;
const POST_TIMEOUT_MS = 30 * 1000;
const BOARD_THREAD = '8';
/** The note that opens a case reaches an inbox. The note that ends one needs no act of a bird. */
const BOARD_TO = 'kestrel';
const CORE = 'tools/build-core.js';
const GATE = 'manifest-gate.js';
const BUILDER = 'tools/build.mjs';
const SUITE = 'suite.manifest.json';
const STATE_SCHEMA = 'tepna.built-page-age-state/1';
const NOT_READ = 'the served copies in `docs/`, the analysis pages and `docs/TOOLS-INDEX.md`';

/* ── git, objects only ─────────────────────────────────────────────────────────────────────── */

let gitEnv = null;
/** The environment without the variables that tie git to one repository. A hook sets GIT_DIR for another
 *  tree. The helper asks git for the names, so one answer serves all calls of a run. */
const cleanEnv = () => {
  gitEnv ??= withoutCallerGitEnv();
  return gitEnv;
};

/** A git call in `dir`. */
function gitRun(dir, args, input) {
  const r = spawnSync('git', args, { cwd: dir, input, env: cleanEnv(), maxBuffer: 1 << 30, timeout: GIT_TIMEOUT_MS });
  if (r.error || r.status !== 0) throw new Error(`\`git ${args[0]}\` failed: ${(r.error ? r.error.message : r.stderr.toString()).trim().split('\n')[0] || `status ${r.status}`}`);
  return r.stdout;
}

/** A reader over one repository. `texts(commit, paths)` gives Map(path → text, or null when absent). */
export function gitReader(dir) {
  const byOid = new Map();
  return {
    resolve: (rev) =>
      gitRun(dir, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`])
        .toString()
        .trim(),
    stampOf: (commit) => Number(gitRun(dir, ['show', '-s', '--format=%ct', commit]).toString().trim()) * 1000,
    /** First-parent commits that touch one of `paths`, newest first. */
    touching(commit, paths, max) {
      const out = gitRun(dir, ['log', '--first-parent', `--max-count=${max}`, '--format=%H %ct %s', commit, '--', ...paths.map((p) => `:(literal)${p}`)]).toString();
      return out
        .split('\n')
        .filter(Boolean)
        .map((l) => {
          const [sha, ct] = l.split(' ', 2);
          return { sha, atMs: Number(ct) * 1000, subject: l.slice(sha.length + ct.length + 2) };
        });
    },
    texts(commit, paths) {
      const want = [...new Set(paths)];
      const oids = new Map();
      const ls = want.length ? gitRun(dir, ['--literal-pathspecs', 'ls-tree', '-z', commit, '--', ...want]).toString() : '';
      for (const row of ls.split('\0').filter(Boolean)) {
        const m = /^\d+ blob ([0-9a-f]+)\t([\s\S]*)$/.exec(row);
        if (m) oids.set(m[2], m[1]);
      }
      const need = [...new Set([...oids.values()].filter((o) => !byOid.has(o)))];
      if (need.length) {
        const buf = gitRun(dir, ['cat-file', '--batch'], `${need.join('\n')}\n`);
        let at = 0;
        for (const oid of need) {
          const nl = buf.indexOf(10, at);
          const m = /^([0-9a-f]+) blob (\d+)$/.exec(buf.toString('utf8', at, nl));
          if (!m || m[1] !== oid) throw new Error(`\`git cat-file\` gave no text for object ${oid}`);
          const size = Number(m[2]);
          byOid.set(oid, buf.toString('utf8', nl + 1, nl + 1 + size));
          at = nl + 1 + size + 1;
        }
      }
      return new Map(want.map((p) => [p, oids.has(p) ? byOid.get(oids.get(p)) : null]));
    }
  };
}

/* ── one page, built in memory at one commit ───────────────────────────────────────────────── */

const engines = new Map();
/** The build engine as `coreText` and `gateText` define it. A change of the engine is a source change
 *  too, so the walk must build an older commit with the engine of that commit. */
function engineOf(coreText, gateText) {
  const key = `${coreText}\0${gateText}`;
  if (!engines.has(key)) {
    const load = (text, filename) => {
      const box = { module: { exports: {} }, TextEncoder, console };
      vm.runInNewContext(text, box, { filename });
      return box.module.exports;
    };
    engines.set(key, { build: load(coreText, CORE), gate: load(gateText, GATE) });
  }
  return engines.get(key);
}

export const sourceOf = (page) => page.replace(/\.html$/, '.src.html');

/** The page that the source at `commit` builds → { html } or { error }. An error is a source that does
 *  not build, which is an answer: no committed page can hold it. A git failure throws. */
export function buildAt(git, commit, page) {
  const src = sourceOf(page);
  const base = git.texts(commit, [src, CORE, GATE, SUITE]);
  const gone = [...base].filter(([, t]) => t === null).map(([p]) => p);
  if (gone.length) return { error: `${gone.join(', ')} is absent` };
  try {
    const { build, gate } = engineOf(base.get(CORE), base.get(GATE));
    const refs = build.scanRefs(base.get(src));
    const assets = Object.fromEntries([...git.texts(commit, [...refs.styles, ...refs.scripts])].filter(([, t]) => t !== null));
    const suiteVersion = JSON.parse(base.get(SUITE)).version;
    return { html: build.build({ srcHtml: base.get(src), assets, suiteVersion, isComputeAsset: gate.isComputeAsset }).html };
  } catch (e) {
    return { error: String(e?.message ?? e).split('\n')[0] };
  }
}

/** The files that a committed page carries, by the name on each inlined block. */
export const heldFiles = (html) => [...new Set([...html.matchAll(/<(?:script|style)\b[^>]*?\sdata-inline-src="([^"]+)"/g)].map((m) => m[1]).filter((n) => !n.startsWith('inline:')))];

/** Read one page at `main` → { page, state: 'fresh' | 'old' | 'unread', … }.
 *  An `old` page carries `since`: the oldest change that it does not hold. */
export function readPage(git, main, page, nowMs, walkMax = WALK_MAX, timeIsUp = () => false) {
  const unread = (reason, more = false) => ({ page, state: 'unread', reason, more });
  if (timeIsUp()) return unread('the time limit of the run ended before this page');
  try {
    const committed = git.texts(main, [page]).get(page);
    if (committed === null) return unread('the page is absent at this commit');
    const now = buildAt(git, main, page);
    if (now.html === committed) return { page, state: 'fresh' };
    const srcText = git.texts(main, [sourceOf(page), CORE]);
    let refs = [];
    if (srcText.get(sourceOf(page)) !== null && !now.error) {
      const r = engineOf(srcText.get(CORE), git.texts(main, [GATE]).get(GATE)).build.scanRefs(srcText.get(sourceOf(page)));
      refs = [...r.styles, ...r.scripts];
    }
    /* The files that the page holds, and the files that its source names now. A file that entered and
       left between the two moved the source page also, so the walk still stops at each commit. */
    const inputs = [...new Set([sourceOf(page), SUITE, CORE, GATE, ...heldFiles(committed), ...refs])];
    const commits = git.touching(main, inputs, walkMax);
    let at = -1;
    for (const [i, c] of commits.entries()) {
      if (timeIsUp()) return unread(`the time limit of the run ended after ${i} change(s) of its source`);
      if (buildAt(git, c.sha, page).html === committed) {
        at = i;
        break;
      }
    }
    if (at < 0) return unread(`none of the last ${commits.length} change(s) of its source builds the committed bytes`, commits.length === walkMax);
    if (at === 0) return unread('the newest change of its source builds the committed bytes, and main does not: this tool does not know an input of the page');
    const since = commits[at - 1];
    if (since.atMs - nowMs > CLOCK_SLACK_MS) return unread(`the change ${since.sha.slice(0, 10)} has a merge time after the clock of this computer`);
    return { page, state: 'old', since: { sha: since.sha, atMs: since.atMs, subject: since.subject }, ageMs: Math.max(0, nowMs - since.atMs), waiting: at, buildError: now.error ?? null };
  } catch (e) {
    return unread(String(e?.message ?? e).split('\n')[0]);
  }
}

/** The pages that `tools/build.mjs` owns at `main`, read from the two lists that it reads. */
export function ownedPages(git, main) {
  const t = git.texts(main, [CORE, GATE, BUILDER]);
  for (const [p, text] of t) if (text === null) throw new Error(`${p} is absent at this commit`);
  const bundles = [...(engineOf(t.get(CORE), t.get(GATE)).gate.MANIFEST_BUNDLES ?? [])];
  const m = /\bconst ORCHESTRATORS = \[([^\]]*)\]/.exec(t.get(BUILDER));
  const orchestrators = m ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) : [];
  if (!bundles.length || !orchestrators.length) throw new Error(`the list of owned pages in ${bundles.length ? BUILDER : GATE} did not read`);
  return [...bundles, ...orchestrators];
}

/* ── the cases ─────────────────────────────────────────────────────────────────────────────── */

/** At the limit is not over it. */
export const isOver = (r, limitMs = LIMIT_MS) => r.state === 'old' && r.ageMs > limitMs;

/** The open cases after this read, with what opened and what ended. Pure.
 *  An unread page neither opens nor ends a case. */
export function nextCases(prev, rows, nowMs, limitMs = LIMIT_MS) {
  const byPage = new Map(rows.map((r) => [r.page, r]));
  const cases = {};
  const opened = [];
  const ended = [];
  for (const [page, c] of Object.entries(prev)) {
    const r = byPage.get(page);
    if (r && (r.state === 'unread' || isOver(r, limitMs))) cases[page] = c;
    else ended.push({ page, openedAtMs: c.openedAtMs, why: !r ? 'it is no longer a built page' : r.state === 'fresh' ? 'it holds its source again' : 'the change of that case is in the page' });
  }
  for (const r of rows)
    if (isOver(r, limitMs) && !(r.page in prev)) {
      cases[r.page] = { openedAtMs: nowMs, since: r.since.sha, sinceMs: r.since.atMs };
      opened.push(r);
    }
  return { cases, opened, ended };
}

/** The state file → the open cases. No file is a first run. A file that does not parse is NOT empty:
 *  an empty reading would post each open case again. */
export function readCases(path) {
  if (!existsSync(path)) return {};
  const s = JSON.parse(readFileSync(path, 'utf8'));
  const cases = s?.cases;
  if (s?.schema !== STATE_SCHEMA || !cases || typeof cases !== 'object' || Array.isArray(cases)) throw new Error('it is not a state file of this tool');
  for (const [p, c] of Object.entries(cases)) if (!Number.isFinite(c?.openedAtMs)) throw new Error(`the case of ${p} has no time`);
  return cases;
}

/* ── text and verdict ──────────────────────────────────────────────────────────────────────── */

const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
export const ageText = (ms) => `${Math.floor(ms / 3600000)} h ${String(Math.floor((ms % 3600000) / 60000)).padStart(2, '0')} min`;

const oldLine = (r) =>
  `\`${r.page}\` does not hold a change that merged ${ageText(r.ageMs)} ago (${iso(r.since.atMs)}, ${r.since.sha.slice(0, 10)}: ${r.since.subject}). ${r.waiting} change(s) wait.${r.buildError ? ` Its source on main does not build: ${r.buildError}.` : ''}`;

export function noteText({ opened, ended, rows, main, limitMs = LIMIT_MS }) {
  const unread = rows.filter((r) => r.state === 'unread');
  const lines = [`Alarm for old built pages (\`${SELF}\`, main ${main.slice(0, 10)}).`, ''];
  if (opened.length)
    lines.push(
      `Older than their source for more than ${limitMs / 3600000} hours:`,
      ...opened.map((r) => `- ${oldLine(r)}`),
      '',
      'The walker builds these pages in its regeneration PR. Read its log for a late or failed build.',
      ''
    );
  if (ended.length) lines.push('Ended:', ...ended.map((e) => `- \`${e.page}\`: ${e.why}. The case opened at ${iso(e.openedAtMs)}.`), '');
  if (unread.length) lines.push('Not read in this run:', ...unread.map((r) => `- \`${r.page}\`: ${r.reason}.`), '');
  lines.push('This tool posts one time for each case, and one time when the case ends.');
  return `${lines.join('\n')}\n`;
}

export function verdictOf({ rows, main, refStampMs, reason = null, limitMs = LIMIT_MS }) {
  const old = rows.filter((r) => r.state === 'old');
  const over = old.filter((r) => isOver(r, limitMs));
  const unread = rows.filter((r) => r.state === 'unread');
  const checked = rows.length - unread.length;
  const status = reason ? 'NOT_RUN' : over.length ? 'FAIL' : checked === 0 ? 'UNKNOWN' : unread.length ? 'SHORTFALL' : 'PASS';
  const why = [];
  if (over.length) why.push(`${over.length} page(s) over ${limitMs / 3600000} h: ${over.map((r) => `${r.page} (${ageText(r.ageMs)})`).join(', ')}`);
  if (unread.length) why.push(`${unread.length} page(s) not read: ${unread.map((r) => `${r.page} (${r.reason})`).join('; ')}`);
  const v = Verdict.make({
    gate: 'built-page-age',
    status,
    population: { checked, eligible: rows.length, excluded: unread.length },
    criterion: { name: 'pages_over_limit', threshold: 0, unit: 'pages', direction: 'lte' },
    result:
      reason || checked === 0
        ? null
        : {
            pages_over_limit: over.length,
            limit_hours: limitMs / 3600000,
            pages_old: old.length,
            oldest_age_minutes: old.length ? Math.floor(Math.max(...old.map((r) => r.ageMs)) / 60000) : null,
            oldest_age_reason: old.length ? null : 'each page that was read holds its source',
            pages: old.map((r) => ({ page: r.page, age_minutes: Math.floor(r.ageMs / 60000), since: r.since.sha, waiting: r.waiting, build_error: r.buildError }))
          },
    evidence: main ? [`git:${main}`, SELF] : [SELF],
    reason: reason ?? (why.length ? why.join('. ') : null),
    producedBy: { tool: SELF, commit: main ?? null, commitReason: main ? null : 'the commit to read did not resolve', refStamp: refStampMs ? iso(refStampMs) : null },
    at: new Date().toISOString()
  });
  const check = Verdict.validate(v);
  if (!check.ok) throw new Error(`the verdict of this tool is not valid: ${check.errors.join('; ')}`);
  return v;
}

export const exitOf = ({ rows, limitMs = LIMIT_MS }) => (rows.length === 0 || rows.some((r) => r.state === 'unread') ? 2 : rows.some((r) => isOver(r, limitMs)) ? 1 : 0);

/* ── one run ───────────────────────────────────────────────────────────────────────────────── */

/** Read all owned pages. `error` is set when nothing could be read at all. */
export function readAll(dir, ref, nowMs, { first = WALK_FIRST, max = WALK_MAX, budgetMs = BUDGET_MS, clock = Date.now } = {}) {
  let main = null;
  try {
    const git = gitReader(dir);
    main = git.resolve(ref);
    const refStampMs = git.stampOf(main);
    const end = clock() + budgetMs;
    const timeIsUp = () => clock() >= end;
    const short = ownedPages(git, main).map((p) => readPage(git, main, p, nowMs, first, timeIsUp));
    const rows = short.map((r) => (r.state === 'unread' && r.more ? readPage(git, main, r.page, nowMs, max, timeIsUp) : r));
    return { main, refStampMs, rows, error: null };
  } catch (e) {
    return { main, refStampMs: null, rows: [], error: `${ref} did not read. ${String(e?.message ?? e).split('\n')[0]}` };
  }
}

/** The posting run. Each reach outside is a parameter, so the self-test drives the same code.
 *  THE STATE MOVES ONLY AFTER THE POST LANDED. The new state is on disk beside the old one before the
 *  post, so a folder that takes no file stops the run before it can post one case each hour. */
export function postRun({ dir, ref, nowMs, statePath, fetch, post, limits }) {
  const none = (error) => ({ read: { main: null, refStampMs: null, rows: [], error }, code: 2, posted: false, error });
  let prev;
  try {
    prev = readCases(statePath);
  } catch (e) {
    return none(`the state file ${statePath} did not read: ${e.message}`);
  }
  const fetched = fetch();
  if (fetched !== true) return none(`the fetch of main failed, so the local ref can be old: ${fetched}`);
  const read = readAll(dir, ref, nowMs, limits);
  if (read.error) return { read, code: 2, posted: false, error: read.error };
  const { cases, opened, ended } = nextCases(prev, read.rows, nowMs);
  const code = exitOf(read) === 2 ? 2 : 0; // the note carries a finding, and exit 1 is a crash
  if (!opened.length && !ended.length) return { read, code, posted: false, error: null };
  const next = `${statePath}.next`;
  try {
    mkdirSync(dirname(statePath), { recursive: true });
    writeFileSync(next, `${JSON.stringify({ schema: STATE_SCHEMA, cases }, null, 1)}\n`);
  } catch (e) {
    return { read, code: 2, posted: false, error: `the state did not write, so nothing was posted: ${e.message}` };
  }
  const landed = post(noteText({ opened, ended, rows: read.rows, main: read.main }), opened.length ? 'warning' : 'note', opened.length ? BOARD_TO : null);
  if (landed !== true) {
    rmSync(next, { force: true });
    return { read, code: 2, posted: false, error: `the post did not land, and the next run tries again: ${landed}` };
  }
  renameSync(next, statePath);
  return { read, code, posted: true, error: null };
}

function fetchMain() {
  try {
    gitRun(ROOT, ['fetch', '--quiet', 'origin', 'main']);
    return true;
  } catch (e) {
    return e.message;
  }
}

/** The post is the timer's own, so it carries the timer's name (board #32474). The text names the walker, whose builds it is about. */
function postToBoard(text, kind, to) {
  const bin = process.env.AGENT_BOARD_BIN || join(process.env.HOME || '', '.local/bin/agent-board');
  const r = spawnSync(bin, ['--as', 'built-page-age', 'post', BOARD_THREAD, '--kind', kind, ...(to ? ['--to', to] : []), '-'], { input: text, encoding: 'utf8', timeout: POST_TIMEOUT_MS });
  return r.status === 0 ? true : (r.error?.message ?? r.stderr ?? '').trim().split('\n')[0] || `status ${r.status}`;
}

function print(read, extra, asJson) {
  if (asJson) return void console.log(JSON.stringify(verdictOf({ ...read, reason: read.error }), null, 1));
  if (read.error) console.log(`built-page-age: it could not look. ${read.error}`);
  else {
    console.log(`built-page-age: main ${read.main.slice(0, 10)} (${iso(read.refStampMs)}), ${read.rows.length} built page(s), limit ${LIMIT_MS / 3600000} h`);
    for (const r of read.rows)
      console.log(r.state === 'fresh' ? `  ✓ ${r.page} holds its source` : r.state === 'unread' ? `  ? ${r.page} was not read: ${r.reason}` : `  ${isOver(r) ? '✕' : '·'} ${oldLine(r)}`);
    console.log(`  not in this read: ${NOT_READ}.`);
  }
  if (extra) console.log(extra);
}

/* ── self-test ─────────────────────────────────────────────────────────────────────────────── */

/** Made-up pages in a temporary repository, with the real build engine. No real page is read. */
export function selftest() {
  const fail = [];
  let n = 0;
  const t = (name, ok) => {
    n++;
    if (!ok) fail.push(name);
  };
  const H = 3600000;
  const T0 = Date.UTC(2026, 0, 5, 0, 0, 0);
  const tmp = mkdtempSync(join(tmpdir(), 'built-page-age-'));
  try {
    const repo = join(tmp, 'repo');
    mkdirSync(join(repo, 'tools'), { recursive: true });
    const g = (args, atMs = T0) => {
      const env = {
        ...cleanEnv(),
        GIT_COMMITTER_DATE: `${atMs / 1000} +0000`,
        GIT_AUTHOR_DATE: `${(T0 - 900 * H) / 1000} +0000`
      };
      const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
        cwd: repo,
        env,
        encoding: 'utf8'
      });
      if (r.status !== 0) throw new Error(`self-test git ${args[0]}: ${r.stderr}`);
      return r.stdout.trim();
    };
    const put = (files) => {
      for (const [p, text] of Object.entries(files)) writeFileSync(join(repo, p), text);
    };
    const commit = (files, atMs, subject = 'source') => {
      put(files);
      g(['add', '-A']);
      g(['commit', '-q', '--allow-empty', '-m', subject], atMs);
      return g(['rev-parse', 'HEAD']);
    };
    const git = gitReader(repo);
    const built = (page) => {
      const b = buildAt(git, g(['rev-parse', 'HEAD']), page);
      if (b.error) throw new Error(`self-test build of ${page}: ${b.error}`);
      return b.html;
    };
    const regen = (atMs, pages = ['A.html', 'B.html', 'C D.html']) => commit(Object.fromEntries(pages.map((p) => [p, built(p)])), atMs, 'regen');
    const gateText = readFileSync(join(ROOT, GATE), 'utf8');
    const gateOf = (list) => gateText.replace(/var MANIFEST_BUNDLES = \[[^\]]*\]/, `var MANIFEST_BUNDLES = [${list.map((p) => `'${p}'`).join(', ')}]`);
    const page = (...js) =>
      `<!doctype html><html><head><title>T · v0.0.0</title><link rel="stylesheet" href="s.css"></head><body>${js.map((f) => `<script src="${f}"></script>`).join('')}</body></html>`;
    const at = (h) => T0 + h * H;
    const rd = (h, p = 'A.html', max) => readPage(git, g(['rev-parse', 'HEAD']), p, at(h), max);

    g(['init', '-q', '-b', 'main']);
    copyFileSync(join(ROOT, CORE), join(repo, CORE));
    commit(
      {
        [GATE]: gateOf(['A.html', 'B.html']),
        [BUILDER]: "const ORCHESTRATORS = ['C D.html'];\n",
        [SUITE]: '{"version":"1.0.0"}',
        's.css': 'p{color:red}',
        'a.js': 'var a = 1;',
        'b.js': 'var b = 1;',
        'A.src.html': page('a.js'),
        'B.src.html': page('b.js'),
        'C D.src.html': page('a.js', 'b.js')
      },
      at(-20)
    );
    t('a page that no commit holds is unread, not fresh', rd(0, 'A.html').state === 'unread');
    regen(at(-19));
    t('the owned pages come from both lists', JSON.stringify(ownedPages(git, 'HEAD')) === '["A.html","B.html","C D.html"]');
    t('a page that holds its source is fresh', rd(0).state === 'fresh' && rd(0, 'C D.html').state === 'fresh');

    const first = commit({ 'a.js': 'var a = 2;' }, at(0), 'first change');
    commit({ 'a.js': 'var a = 3;' }, at(4), 'second change');
    commit({ 'note.txt': 'x' }, at(4.5), 'no input of a page');
    const r5 = rd(5);
    t('the age is that of the OLDEST change the page does not hold', r5.state === 'old' && r5.since.sha === first && r5.ageMs === 5 * H);
    t('the age runs from the merge time, not from the author time', r5.since.atMs === at(0));
    t('the number of waiting changes counts only the inputs of the page', r5.waiting === 2);
    t('a page without the changed file stays fresh', rd(5, 'B.html').state === 'fresh');
    t('an owned page with a space in its name is read the same way', rd(5, 'C D.html').since?.sha === first);
    t('at 6 h exactly a page is not over the limit', !isOver(rd(6)));
    t('one second past 6 h it is', isOver(rd(6 + 1 / 3600)));

    /* the walker built the first change only: the case of that change ends, and a new age starts */
    const behind = g(['rev-parse', 'HEAD']);
    g(['switch', '-q', '-c', 'partial', first]);
    const partial = built('A.html');
    g(['switch', '-q', 'main']);
    commit({ 'A.html': partial }, at(7), 'regen of an older commit');
    const p7 = rd(7);
    t('a page built from an older commit ages from the NEXT change', p7.state === 'old' && p7.ageMs === 3 * H && p7.waiting === 1);

    commit({ 'a.js': 'var a = 2;' }, at(8), 'take the second change back');
    t('a change that was taken back leaves no old page', rd(20).state === 'fresh');

    /* other inputs than a script */
    regen(at(9));
    commit({ 's.css': 'p{color:blue}' }, at(10));
    t('a style is an input', rd(12).ageMs === 2 * H);
    regen(at(12));
    commit({ 'A.src.html': page('a.js', 'b.js') }, at(13));
    commit({ 'b.js': 'var b = 2;' }, at(14));
    t('a script that the page does not name yet is read from the source page', rd(15).ageMs === 2 * H && rd(15).waiting === 2);
    regen(at(15));
    commit({ [SUITE]: '{"version":"1.0.1"}' }, at(16));
    t('the version of the suite is an input', rd(17).ageMs === 1 * H);
    regen(at(17));
    commit({ [CORE]: readFileSync(join(ROOT, CORE), 'utf8').replace("'<style data-inline-src=\"' + href", "'<style  data-inline-src=\"' + href") }, at(18), 'the engine changes');
    const eng = rd(21);
    t('a change of the build engine is a source change, and the walk builds with the older engine', eng.state === 'old' && eng.ageMs === 3 * H);
    regen(at(22));

    /* a script that leaves the page */
    commit({ 'b.js': 'var b = 3;' }, at(23));
    commit({ 'A.src.html': page('a.js') }, at(24));
    t('a script that the page holds stays an input after its source drops it', rd(25).ageMs === 2 * H && rd(25).waiting === 2);
    regen(at(25));

    /* a source that does not build */
    commit({ 'A.src.html': page('a.js', 'absent.js') }, at(26), 'names a file that is not there');
    const broken = rd(33);
    t('a source that does not build is an old page, with the error named', isOver(broken) && /absent\.js/.test(broken.buildError ?? '') && broken.ageMs === 7 * H);
    const brokenAt = g(['rev-parse', 'HEAD']);

    /* what it cannot read */
    t('a walk that ends too early is unread, never old and never fresh', rd(33, 'A.html', 1).state === 'unread');
    t('a page that is not at the commit is unread', rd(33, 'Z.html').state === 'unread');
    t('a merge time after the clock is unread', rd(20).state === 'unread');
    commit({ 'A.src.html': page('a.js'), 'A.html': `${built('B.html')}<!-- hand edit -->` }, at(34));
    t('a page with bytes that no source built is unread', rd(35).state === 'unread');
    const handEdit = g(['rev-parse', 'HEAD']);
    /* one page that no commit builds, first in the list, beside a page that is over the limit */
    commit({ 'b.js': 'var b = 4;' }, at(34.5));
    let ticks = 0;
    const tight = { first: 3, max: 300, budgetMs: 14, clock: () => ticks++ };
    const timed = readAll(repo, 'HEAD', at(42), tight).rows;
    t('a page that the time did not settle is unread, with that reason', timed[0].page === 'A.html' && timed[0].state === 'unread' && /time limit/.test(timed[0].reason));
    ticks = 0;
    const notes = [];
    const late = postRun({ dir: repo, ref: 'HEAD', nowMs: at(42), statePath: join(tmp, 'late', 'cases.json'), fetch: () => true, post: (text) => !!notes.push(text), limits: tight });
    t('and a page over the limit still gets its note when the time ends', late.code === 2 && notes.length === 1 && /- `B\.html` does not hold/.test(notes[0]));
    t(
      'with no time at all each page is unread, and none is fresh',
      readAll(repo, `${brokenAt}~1`, at(42), { budgetMs: 0 }).rows.every((r) => r.state === 'unread')
    );
    t(
      'with time the long walk settles what the short one did not',
      readAll(repo, `${brokenAt}~1`, at(33), { first: 1 }).rows.every((r) => r.state !== 'unread') && readAll(repo, behind, at(5), { first: 1 }).rows[0].ageMs === 5 * H
    );
    t('a commit that does not resolve reads nothing and says so', !!readAll(repo, 'no-such-ref', at(35)).error);
    t('a folder that is no repository reads nothing and says so', !!readAll(tmp, 'HEAD', at(35)).error);
    commit({ [BUILDER]: 'const NOTHING = 1;\n' }, at(35));
    t('a page list that does not parse is an error, not a shorter list', /ORCH|list of owned pages/.test(readAll(repo, 'HEAD', at(35)).error ?? ''));

    /* the cases */
    const old = (p, h) => ({ page: p, state: 'old', ageMs: h * H, since: { sha: 'c'.repeat(40), atMs: at(0), subject: 's' }, waiting: 1, buildError: null });
    const fresh = (p) => ({ page: p, state: 'fresh' });
    const blind = (p) => ({ page: p, state: 'unread', reason: 'r' });
    const c1 = nextCases({}, [old('A', 7), old('B', 5), fresh('C')], at(7));
    t('only a page over the limit opens a case', c1.opened.map((r) => r.page).join() === 'A' && Object.keys(c1.cases).join() === 'A');
    const c2 = nextCases(c1.cases, [old('A', 8), old('B', 6.5), fresh('C')], at(8));
    t('an open case does not open again, and a second page opens its own', c2.opened.map((r) => r.page).join() === 'B' && !c2.ended.length && c2.cases.A.openedAtMs === at(7));
    const c3 = nextCases(c2.cases, [blind('A'), fresh('B'), blind('C')], at(9));
    t('an unread page keeps its case open and opens none', c3.ended.map((e) => e.page).join() === 'B' && Object.keys(c3.cases).join() === 'A' && !c3.opened.length);
    t('a page that is old again but under the limit ends its case', nextCases(c1.cases, [old('A', 1)], at(9)).ended.length === 1);
    t('a page that left the list ends its case', nextCases(c1.cases, [fresh('B')], at(9)).ended[0]?.why.includes('no longer'));

    /* the posting run, through the same code as the timer */
    const statePath = join(tmp, 'state', 'cases.json');
    const board = [];
    let lands = true;
    const run = (ref, h, over = {}) =>
      postRun({ dir: repo, ref, nowMs: at(h), statePath, fetch: () => true, post: (text, kind, to) => (lands ? !!board.push({ text, kind, to }) : 'the board is closed'), ...over });
    t('under the limit nothing is posted and the run passes', run(behind, 5).code === 0 && board.length === 0 && !existsSync(statePath));
    lands = false;
    const lost = run(behind, 7);
    t('a post that does not land exits 2 and keeps no state', lost.code === 2 && !existsSync(statePath) && !existsSync(`${statePath}.next`));
    lands = true;
    const hit = run(behind, 7);
    t(
      'over the limit one note goes out to the coordinator, and the run exits 0 because the note landed',
      hit.code === 0 && board.length === 1 && board[0].kind === 'warning' && board[0].to === BOARD_TO
    );
    t('the note names each page over the limit, and no other page', board[0].text.includes('`A.html`') && board[0].text.includes('`C D.html`') && !board[0].text.includes('`B.html`'));
    t('the same case posts nothing on the next run', run(behind, 8).code === 0 && board.length === 1);
    t('a fetch that fails reads nothing, posts nothing and exits 2', run(behind, 9, { fetch: () => 'no network' }).code === 2 && board.length === 1);
    const blindRun = run(handEdit, 35);
    t(
      'a run that cannot read a page exits 2, and does not say that its case ended',
      blindRun.code === 2 && !/- `A\.html`: .*The case opened/.test(board.at(-1).text) && 'A.html' in readCases(statePath)
    );
    const before = board.length;
    const okAt = g(['rev-parse', `${brokenAt}~1`]);
    t(
      'the end of a case posts one note',
      run(okAt, 36).code === 0 && board.length === before + 1 && board.at(-1).kind === 'note' && board.at(-1).to === null && board.at(-1).text.includes('`A.html`')
    );
    t('and the run after that posts nothing', run(okAt, 37).code === 0 && board.length === before + 1);
    writeFileSync(statePath, '{"cases":');
    t('a state file that does not parse exits 2, posts nothing and stays as it is', run(behind, 9).code === 2 && board.length === before + 1 && readFileSync(statePath, 'utf8') === '{"cases":');
    writeFileSync(statePath, '{"cases":{}}');
    t('a state file of another shape exits 2', run(behind, 9).code === 2);
    writeFileSync(join(tmp, 'file'), '');
    t('a state that cannot be written stops the run before the post', run(behind, 9, { statePath: join(tmp, 'file', 'cases.json') }).code === 2 && board.length === before + 1);

    /* the verdict and the exit code */
    const verdict = (rows, reason = null) => verdictOf({ rows, main: 'c'.repeat(40), refStampMs: T0, reason }).status;
    t(
      'the verdict separates pass, fail, a part unread, all unread and not run',
      [verdict([fresh('A')]), verdict([old('A', 7)]), verdict([fresh('A'), blind('B')]), verdict([blind('B')]), verdict([], 'no ref')].join() === 'PASS,FAIL,SHORTFALL,UNKNOWN,NOT_RUN'
    );
    t('an unread page outranks a finding in the exit code', exitOf({ rows: [old('A', 7), blind('B')] }) === 2 && exitOf({ rows: [old('A', 7)] }) === 1 && exitOf({ rows: [old('A', 5)] }) === 0);
    t('no page at all is not a pass', exitOf({ rows: [] }) === 2);
    t(
      'an age with no old page is null with a reason',
      (() => {
        const r = verdictOf({ rows: [fresh('A')], main: 'c'.repeat(40), refStampMs: T0 }).result;
        return r.oldest_age_minutes === null && !!r.oldest_age_reason;
      })()
    );

    /* the line of the service, with the tool in three states */
    const unit = readFileSync(join(ROOT, 'tools', 'systemd', 'tepna-built-page-age.service'), 'utf8');
    const line = /^ExecStart=\/bin\/sh -c '([^']+)'$/m.exec(unit)?.[1] ?? 'exit 99';
    const home = join(tmp, 'home');
    const service = () => spawnSync('/bin/sh', ['-c', line.replaceAll('%h', home)], { encoding: 'utf8', env: { ...process.env, HOME: home, AGENT_BOARD_BIN: '/bin/false' } });
    const tool = join(home, 'Tepna', SELF);
    mkdirSync(dirname(tool), { recursive: true });
    t('the service passes while the tool is not on main', service().status === 0);
    copyFileSync(fileURLToPath(import.meta.url), tool);
    const crash = service();
    t('the service FAILS when a module of the tool does not load', crash.status !== 0 && crash.status !== 99 && /ERR_MODULE_NOT_FOUND/.test(crash.stderr));
    writeFileSync(tool, 'process.exit(process.argv[2] === "--post" ? 0 : 3);\n');
    t('and it passes when the posting run exits 0', service().status === 0);
    const minutes = Number(/^TimeoutStartSec=(\d+)min$/m.exec(unit)?.[1]);
    t('a run that reaches its limit still answers before verdict-adoption stops it', BUDGET_MS + 30 * 1000 <= DEFAULT_EMITS_TIMEOUT_MS);
    t('the service waits longer than the slowest run: the reads, a fetch, one git call and the post', minutes * 60000 > BUDGET_MS + 2 * GIT_TIMEOUT_MS + POST_TIMEOUT_MS);

    /* the command line */
    const cli = (...a) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...a], { encoding: 'utf8', env: { ...process.env, AGENT_BOARD_BIN: '/bin/false' } });
    const bad = cli('--pots');
    t('an unknown flag exits 2 before it reads', bad.status === 2 && /unknown flag --pots/.test(bad.stderr) && !bad.stdout);
    t('--ref without a value exits 2', cli('--ref').status === 2);
    t('--post with --ref exits 2, because the alarm is about main only', cli('--post', '--ref', 'HEAD').status === 2);
    const thrown = spawnSync(
      process.execPath,
      ['--import', 'data:text/javascript,Date.prototype.toISOString=()=>{throw new Error("planted")}', fileURLToPath(import.meta.url), '--json', '--ref', 'no-such-ref-anywhere'],
      { encoding: 'utf8' }
    );
    t('an error that escapes the run exits 2 and names itself', thrown.status === 2 && /stopped on an error[\s\S]*planted/.test(thrown.stderr));
    const nr = cli('--json', '--ref', 'no-such-ref-anywhere');
    t('a ref that does not resolve exits 2 with a NOT_RUN object', nr.status === 2 && JSON.parse(nr.stdout).status === 'NOT_RUN');
  } catch (e) {
    n++;
    fail.push(`the self-test stopped: ${e.message}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return { ok: fail.length === 0, legs: n, fail };
}

function main() {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, { boolean: ['--json', '--post', '--selftest'], valued: ['--ref'] }, { tool: 'built-page-age' });
  if (argv.includes('--selftest')) {
    const r = selftest();
    console.log(r.ok ? `built-page-age: all ${r.legs} selftests passed` : `built-page-age: ${r.fail.length} of ${r.legs} selftests FAILED`);
    for (const f of r.fail) console.log(`  ✕ ${f}`);
    process.exit(r.ok ? 0 : 1);
  }
  const refAt = argv.indexOf('--ref');
  if (argv.includes('--post') && refAt >= 0) {
    console.error('✗ built-page-age: --post reads origin/main only, so it takes no --ref. Nothing was read and nothing was written.');
    process.exit(2);
  }
  const ref = refAt >= 0 ? argv[refAt + 1] : 'origin/main';
  const asJson = argv.includes('--json');
  if (argv.includes('--post')) {
    const r = postRun({ dir: ROOT, ref, nowMs: Date.now(), statePath: resolveStatePath(ROOT, 'built-page-age.json'), fetch: fetchMain, post: postToBoard });
    print(r.read, asJson ? null : r.error && !r.read.error ? `  it could not finish. ${r.error}` : r.posted ? `  one note went to thread ${BOARD_THREAD}.` : '  nothing to post.', asJson);
    if (asJson && r.error) console.error(r.error);
    process.exit(r.code);
  }
  const read = readAll(ROOT, ref, Date.now());
  print(read, null, asJson);
  process.exit(exitOf(read));
}

if (isCliEntry(import.meta.url)) {
  try {
    main();
  } catch (e) {
    console.error(`✗ built-page-age: it stopped on an error, so it could not look. ${e?.stack ?? e}`);
    process.exit(2);
  }
}
