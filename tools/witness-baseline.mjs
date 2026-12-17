/*
 * tools/witness-baseline.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * ── THE CLASSICAL BASELINE FOR `survivor-witness.mjs` ───────────────────────────────────────────
 *
 * A peer's framing, and it is structurally exact: the model is a HEURISTIC PROPOSER working because
 * searching is expensive and checking is free — the same bargain a quantum annealer makes. D-Wave's
 * speedup claims did not collapse because the hardware failed; they collapsed when Rønnow, Troyer et
 * al. (Science, 2014) compared against WELL-TUNED CLASSICAL SOLVERS and the advantage evaporated.
 *
 * So: can a dumb enumerator find the same witnesses? It tries a fixed ladder of values against every
 * variable in the condition, keeps whatever separates the two expressions, and uses NO model at all.
 *
 * ⚠️ IT MUST RUN ON THE SAME PROBE SET, not a fresh sample. The probe set was selected BY THE
 * TECHNIQUE — survivors that sit in an `if`, lift cleanly by a balanced-paren scan, and evaluate
 * standalone — and that selection runs toward simple self-contained booleans, which is exactly where
 * an enumerator is strongest. Benchmarking on a different sample would repeat D-Wave's other error:
 * measuring on instances native to your own topology.
 *
 *   node tools/witness-baseline.mjs                               # the whole probe set
 *   node tools/witness-baseline.mjs --max-probes 50                 # a declared budget
 *   node tools/witness-baseline.mjs --state-dir <dir>               # read one planted dir
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { stateDirs, stateJsonFiles } from './mutation-map.mjs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { checkWitness, probesFrom } from './survivor-witness.mjs';
import { spawnSync } from 'node:child_process';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/* MUTATION-SUITE-FOLLOWUPS §1: union-read both state dirs, shared git-common location first. */
const STATE_DIRS = stateDirs(ROOT);

/* ── THE DECLARED ARGV, AND WHY A BUDGET RATHER THAN A SMALLER DEFAULT ───────────────────────────
   Measured 2026-10-30 over 23 state files: 1939 probes at a mean 73 ms each, so a bare run needs
   about 141 s and prints its first line at the end of it. That cost is the whole reason
   `flag-exit-drive.mjs` listed this tool as UNDRIVEN — its 60 s child cap closes first, and a tool
   nothing drives keeps printing a green line no run in the tree ever evaluates.

   The remedy is an OPT-IN budget, never a smaller default. The default population IS the
   measurement here: the question this tool answers is whether a dumb enumerator matches the model
   over the SAME probe set, and a default that quietly read 50 of 1939 would answer a different
   question in the same words. So the full set stays the default, `--max-probes` bounds it on
   request, and a bounded run prints the population it considered beside every percentage.

   `--state-dir` exists for the drive's sake and for a reproduction's: the shared mutation-sweep
   state belongs to another lane, its contents move between sweeps, and a drive must read state it
   planted itself. Unknown argv now refuses, where a bare `includes` ignored it in silence. */
const ARGV_SPEC = { valued: ['--max-probes', '--state-dir'], boolean: ['--selftest'] };

/** `.json` entries in ONE named directory — the `--state-dir` form of `stateJsonFiles`'s union scan. */
export function jsonEntries(dir, { readdirFn = readdirSync } = {}) {
  let names = [];
  try {
    names = readdirFn(dir);
  } catch {
    return []; /* an unreadable dir contributes nothing, and the caller reports the absence */
  }
  return names
    .filter((n) => n.endsWith('.json'))
    .sort()
    .map((n) => ({ name: n, path: join(dir, n) }));
}

/** Every state file lands in ONE of three lists. A file that does not open, or is not JSON, is an input
 *  nobody read; a file with no survivor array is another tool's record and holds no probe. */
export function readState(entries, { readFn = readFileSync, statFn = statSync } = {}) {
  const files = [];
  const noArray = [];
  const unreadable = [];
  for (const e of entries) {
    let j;
    try {
      j = JSON.parse(readFn(e.path, 'utf8'));
    } catch (err) {
      unreadable.push({ name: e.name, why: String(err?.code || err?.message || err).slice(0, 80) });
      continue;
    }
    const s = j && (j.survivors || j.results || j.mutants);
    if (!Array.isArray(s)) {
      noArray.push(e.name);
      continue;
    }
    files.push({ file: j.file || e.name, survivors: s, ...stateDate(j, e.path, statFn) });
  }
  return { files, noArray, unreadable };
}

/** When the sweep ran: its own field, else the file's mtime, labelled as such, else null. */
export function stateDate(j, path, statFn = statSync) {
  for (const k of ['finishedAt', 'at']) {
    const ms = typeof j[k] === 'string' ? Date.parse(j[k]) : Number.NaN;
    if (Number.isFinite(ms)) return { date: new Date(ms).toISOString().slice(0, 10), dateFrom: k };
  }
  try {
    return { date: statFn(path).mtime.toISOString().slice(0, 10), dateFrom: 'mtime' };
  } catch {
    return { date: null, dateFrom: null };
  }
}

/** Is the condition each probe tests still in its source? The state holds no commit, so this is what
 *  says how old it reads. `noSource` counts a probe whose file is not in this tree. */
export function sourceCurrency(probes, readSrc) {
  const cache = new Map();
  const out = { present: 0, gone: 0, noSource: 0 };
  for (const p of probes) {
    if (!cache.has(p.file)) cache.set(p.file, readSrc(p.file));
    const src = cache.get(p.file);
    if (src === null) out.noSource++;
    else if (src.includes(p.a)) out.present++;
    else out.gone++;
  }
  return out;
}

/** A budget wants a positive integer. `--max-probes 0` and `--max-probes x` are refusals, not a full run. */
export function parseBudget(raw) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) return { ok: false, n: null };
  return { ok: true, n };
}

/** Applied so the REPORT can name what it left out: a percentage over an undeclared subset is a false green. */
export function applyBudget(probes, max) {
  const n = Number.isInteger(max) && max > 0 ? Math.min(max, probes.length) : probes.length;
  return { considered: probes.slice(0, n), total: probes.length, truncated: n < probes.length };
}

/* The ladder. Chosen to cover the shapes these guards actually test — nullish, numeric boundary,
   non-finite, empty vs non-empty container, wrong type — and NOT tuned per probe, because a ladder
   tuned against the answers would be the enumerator cheating in the way the model cannot. */
export const LADDER = ['null', 'undefined', '0', '1', '-1', 'NaN', 'Infinity', '-Infinity', '""', '"x"', '[]', '[1]', '{}', 'true', 'false', '5', '300', '0.5'];

const RESERVED = new Set([
  'true',
  'false',
  'null',
  'undefined',
  'NaN',
  'Infinity',
  'typeof',
  'instanceof',
  'Math',
  'Number',
  'String',
  'Array',
  'Object',
  'JSON',
  'Date',
  'Boolean',
  'isFinite',
  'parseInt',
  'parseFloat',
  'in',
  'of',
  'new'
]);

/* Free variables: identifiers that are not property accesses, not calls, not reserved. */
/* ⚠️ THE LADDER MUST BE TUNED PER EXPRESSION, or the comparison measures the ladder rather than the
   model. Every model-only witness in the first run was a value DERIVED from the condition — the
   constant appearing in it, that constant plus one, a string of exactly the length being tested. No
   fixed ladder of any length contains those, so an untuned baseline concedes the whole class by
   construction. That is the asymmetry that made the original D-Wave comparisons unfalsifiable:
   a heuristic beats a classical method that was never tuned for the instance.

   So: lift the numeric literals out of the expression, offer each with ±1, and lift string lengths.
   Ten lines, and the model-only figure becomes a measurement of the model instead of of my ladder. */
export function tunedLadder(expr) {
  const extra = new Set();
  /* ⚠️ SCIENTIFIC NOTATION IS HOUSE STYLE HERE, not a tail. `1e-9`, `1e-12`, `1e-6` are everywhere in
     a DSP suite, and the first version of this regex matched neither the `e` nor its exponent — so
     `Math.abs(den) < 1e-12` was conceded to the model by a CHARACTER CLASS rather than by any
     capability difference. Every such concession is my bug counted as the model's win. */
  for (const m of String(expr).matchAll(/(?<![\w.])(-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)(?![\w.])/g)) {
    const n = Number(m[1]);
    if (!Number.isFinite(n)) continue;
    extra.add(String(n));
    extra.add(String(n + 1));
    extra.add(String(n - 1));
    /* ±1 is meaningless beside 1e-12; a proportional neighbour is what an epsilon threshold needs. */
    if (n !== 0 && Math.abs(n) < 1) {
      extra.add(String(n * 2));
      extra.add(String(n / 2));
    }
    /* a string of exactly that length answers `f.length < N` shapes */
    if (Number.isInteger(n) && n >= 0 && n <= 40) {
      extra.add(JSON.stringify('x'.repeat(n)));
      extra.add(JSON.stringify('x'.repeat(n + 1)));
      extra.add(`new Array(${n})`);
    }
  }
  return [...LADDER, ...extra];
}
export function freeVars(expr) {
  const out = new Set();
  const s = String(expr);
  for (const m of s.matchAll(/(\.)?\b([A-Za-z_$][A-Za-z0-9_$]*)\b(\s*\()?/g)) {
    if (m[1] || m[3]) continue;
    if (RESERVED.has(m[2])) continue;
    out.add(m[2]);
  }
  return [...out];
}

/* Try the ladder. For one variable that is |LADDER| attempts; for several, a bounded sweep — every
   variable at the same ladder index, then one variable varied against a fixed rest. Deliberately NOT
   a full cartesian product: an enumerator allowed unbounded search would beat anything, and the
   question is whether a CHEAP one suffices. */
export function enumerate(a, b, cap = 3000) {
  const vars = freeVars(a);
  if (!vars.length || vars.length > 4) return null;
  let tried = 0;
  const attempt = (decl) => {
    if (tried++ > cap) return null;
    const r = checkWitness(a, b, decl);
    return r.ok ? decl : null;
  };
  const L = tunedLadder(a);
  for (const v of L) {
    const hit = attempt('var ' + vars.map((x) => `${x} = ${v}`).join(', ') + ';');
    if (hit) return hit;
  }
  for (let i = 0; i < vars.length; i++) {
    for (const v of L) {
      for (const base of L) {
        const decl = 'var ' + vars.map((x, k) => `${x} = ${k === i ? v : base}`).join(', ') + ';';
        const hit = attempt(decl);
        if (hit) return hit;
      }
    }
  }
  return null;
}

const IS_MAIN = (() => {
  try {
    return isCliEntry(import.meta.url);
  } catch {
    return false;
  }
})();

/* ABOVE both entry branches: a refusal that ran after the state read would have read state the
   caller never asked for, and the argv it refused might have been the `--state-dir` naming it. */
if (IS_MAIN) refuseUnknownArgvOrExit(process.argv.slice(2), ARGV_SPEC, { tool: 'witness-baseline' });

if (IS_MAIN && process.argv.includes('--selftest')) {
  let pass = 0,
    fail = 0;
  const ok = (n, c, d) => {
    if (c) {
      pass++;
      console.log('  ✓ ' + n);
    } else {
      fail++;
      console.log('  ✗ ' + n + (d ? '  — ' + d : ''));
    }
  };
  /* `b` IS a free variable — it needs a binding; only the callee `f` and the property `.length` are
     excluded. My first expectation here said ["a"] and the assertion caught it, which is what it is
     for: a wrong expectation before a wrong implementation. */
  ok('properties and callees are excluded, arguments are not', JSON.stringify(freeVars('!a || !a.length || f(b)')) === '["a","b"]', JSON.stringify(freeVars('!a || !a.length || f(b)')));
  ok('reserved words are not variables', !freeVars('typeof v !== "number"').includes('typeof'));
  ok('a boundary case is found by the ladder', !!enumerate('h < 0', 'h <= 0'));
  ok('an || → && guard is found', !!enumerate('!x || !x.length', '!x && !x.length'));
  ok('a genuinely equivalent pair returns null', enumerate('a > 1', 'a > 1.0') === null);
  ok('too many variables declines rather than exploding', enumerate('a||b||c||d||e', 'a&&b&&c&&d&&e') === null);
  ok('§1: state dirs try the shared tepna-mutation location first', /tepna-mutation$/.test(STATE_DIRS[0]) && /\.mutation-sweeps$/.test(STATE_DIRS[1]));
  ok('a named state dir keeps only json, sorted', JSON.stringify(jsonEntries('/d', { readdirFn: () => ['b.json', 'a.json', 'c.txt'] }).map((e) => e.name)) === '["a.json","b.json"]');
  ok(
    'an unreadable state dir yields no entries rather than throwing',
    jsonEntries('/d', {
      readdirFn: () => {
        throw new Error('EACCES');
      }
    }).length === 0
  );
  ok(
    'no budget considers the whole set',
    (() => {
      const b = applyBudget([1, 2, 3], null);
      return b.considered.length === 3 && b.total === 3 && b.truncated === false;
    })()
  );
  ok(
    'a budget names the population it left out',
    (() => {
      const b = applyBudget([1, 2, 3], 2);
      return b.considered.length === 2 && b.total === 3 && b.truncated === true;
    })()
  );
  ok('a budget over the set is not a truncation', applyBudget([1, 2], 9).truncated === false);
  ok('a non-integer budget refuses', !parseBudget('x').ok && !parseBudget('0').ok && !parseBudget('2.5').ok && parseBudget('5').n === 5);
  const st = readState(
    [
      { name: 'a.json', path: 'a' },
      { name: 'b.json', path: 'b' },
      { name: 'c.json', path: 'c' },
      { name: 'd.json', path: 'd' }
    ],
    {
      readFn: (p) => ({ a: '{"file":"f.js","survivors":[],"at":"2020-01-01T00:00:00Z"}', b: '{not json', c: '{"findings":1}', d: '{"survivors":[]}' })[p],
      statFn: () => ({ mtime: new Date(Date.UTC(2021, 1, 3)) })
    }
  );
  ok('each state file lands in one list', st.files.length === 2 && st.unreadable.length === 1 && st.unreadable[0].name === 'b.json' && st.noArray.join() === 'c.json', JSON.stringify(st));
  ok(
    'a state file carries its own date, else its mtime, labelled',
    st.files[0].date === '2020-01-01' && st.files[0].dateFrom === 'at' && st.files[1].date === '2021-02-03' && st.files[1].dateFrom === 'mtime'
  );
  const cur = sourceCurrency(
    [
      { file: 'f', a: 'x < 1' },
      { file: 'f', a: 'gone > 1' },
      { file: 'none', a: 'x' }
    ],
    (f) => (f === 'f' ? 'if (x < 1) y' : null)
  );
  ok('a probe whose condition left the source is counted', cur.present === 1 && cur.gone === 1 && cur.noSource === 1, JSON.stringify(cur));
  /* The call site, over planted directories. */
  const tmp = mkdtempSync(join(tmpdir(), 'witness-baseline-'));
  try {
    const run = () => spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--state-dir', tmp, '--max-probes', '1'], { encoding: 'utf8', timeout: 60000 });
    writeFileSync(join(tmp, 'bad.json'), '{not json');
    const none = run();
    ok(
      'a directory with no readable state refuses with exit 2 and prints no table',
      none.status === 2 && /bad\.json/.test(none.stderr) && !/probes considered/.test(none.stdout),
      `status ${none.status}`
    );
    writeFileSync(join(tmp, 'good.json'), JSON.stringify({ file: 'f.js', at: '2020-01-01T00:00:00Z', survivors: [{ line: 1, op: 'cmp', before: 'if (h < 0) x', after: 'if (h <= 0) x' }] }));
    const part = run();
    ok(
      'one unreadable file beside a good one is named and exits 2',
      part.status === 2 && /1 unreadable/.test(part.stdout) && /bad\.json/.test(part.stderr),
      `status ${part.status} ${part.stdout.slice(0, 300)}`
    );
    rmSync(join(tmp, 'bad.json'));
    const whole = run();
    ok(
      'CONTROL: a readable directory exits 0 and prints the state date',
      whole.status === 0 && /2020-01-01/.test(whole.stdout) && /probes considered : 1 of 1/.test(whole.stdout),
      `status ${whole.status} ${whole.stdout.slice(0, 300)}`
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  /* The exit CODE is the contract `flag-exit-drive.mjs` drives, so the leg spawns rather than asserts. */
  const bogus = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--nope'], { encoding: 'utf8', timeout: 20000 });
  ok('an unknown flag refuses with exit 2', bogus.status === 2 && /unknown flag/.test(String(bogus.stderr)), `status ${bogus.status}`);
  console.log(fail ? '\n✗ ' + fail + ' failed, ' + pass + ' passed' : '\n✓ all ' + pass + ' selftests passed');
  process.exit(fail ? 1 : 0);
}

if (IS_MAIN && !process.argv.includes('--selftest')) {
  const argv = process.argv.slice(2);
  const sdIdx = argv.indexOf('--state-dir');
  const STATE_DIR = sdIdx < 0 ? null : argv[sdIdx + 1];
  const mpIdx = argv.indexOf('--max-probes');
  let MAX = null;
  if (mpIdx >= 0) {
    const b = parseBudget(argv[mpIdx + 1]);
    if (!b.ok) {
      console.error(`✗ witness-baseline: --max-probes wants a positive integer, and read ${JSON.stringify(argv[mpIdx + 1])}.`);
      console.error('  nothing was read and nothing was written.');
      process.exit(2);
    }
    MAX = b.n;
  }
  const read = STATE_DIR ? [STATE_DIR] : STATE_DIRS;
  const entries = STATE_DIR ? jsonEntries(STATE_DIR) : stateJsonFiles(ROOT);
  /* §∅: an empty read is a missing INPUT. The earlier form refused only when no DIRECTORY existed, so
     an existing-but-empty state dir fell through to `0 probes` and a `NaN%` witness rate — a number
     printed about a population nothing examined. Both cases exit 2 now. */
  if (!entries.length) {
    console.error('✗ no state json to read — a missing INPUT, not a finding of zero.');
    console.error('  tried: ' + read.join('  then  '));
    process.exit(2);
  }
  const { files, noArray, unreadable } = readState(entries);
  for (const u of unreadable) console.error(`✗ state file not read: ${u.name} — ${u.why}`);
  if (!files.length) {
    console.error(`✗ no survivor array in ${entries.length} state file(s) (${unreadable.length} unreadable, ${noArray.length} without one) — a missing INPUT, not a finding of zero.`);
    process.exit(2);
  }
  const probes = probesFrom(files);
  const budget = applyBudget(probes, MAX);
  const t0 = Date.now();
  let hit = 0,
    miss = 0,
    declined = 0;
  for (const [i, p] of budget.considered.entries()) {
    const w = enumerate(p.a, p.b);
    if (w) hit++;
    else if (freeVars(p.a).length > 4 || !freeVars(p.a).length) declined++;
    else miss++;
    /* A run this long that prints nothing reads as a hang, which is what kept it undriven. Progress
       goes to stderr so it can never be mistaken for the verdict on stdout. */
    if ((i + 1) % 200 === 0) process.stderr.write(`  … ${i + 1} of ${budget.considered.length} probes\n`);
  }
  const sec = (Date.now() - t0) / 1000;
  const n = budget.considered.length;
  const pct = (k) => (n ? `${((100 * k) / n).toFixed(1)}%` : 'no population');
  console.log(`\n▸ CLASSICAL BASELINE — no model, ladder of ${LADDER.length} values`);
  const dates = files
    .map((f) => f.date)
    .filter(Boolean)
    .sort();
  const cur = sourceCurrency(budget.considered, (f) => {
    try {
      return readFileSync(join(ROOT, f), 'utf8');
    } catch {
      return null;
    }
  });
  console.log(`  state files       : ${files.length} with survivors, ${noArray.length} without a survivor array, ${unreadable.length} unreadable  (of ${entries.length})`);
  console.log(
    `  state written     : ${dates.length ? `${dates[0]} to ${dates[dates.length - 1]}` : 'no date'}  (${files.filter((f) => f.dateFrom === 'mtime').length} of ${files.length} by file mtime: the record holds no date)`
  );
  console.log(`  still in source   : ${cur.present} of ${n}  (${cur.gone} gone, ${cur.noSource} with no source file here)`);
  console.log(`  probes considered : ${n} of ${budget.total}${budget.truncated ? `   — BUDGETED by --max-probes ${MAX}; this is NOT the whole set` : ''}`);
  console.log(`  witness found     : ${hit}  (${pct(hit)} of considered)`);
  console.log(`  no witness found  : ${miss}`);
  console.log(`  declined (>4 vars): ${declined}`);
  console.log(`  wall clock        : ${sec.toFixed(1)}s   — no GPU, no model`);
  if (budget.truncated) console.log('  ⚠ a budgeted run answers about its own subset, never about the probe set as a whole.');
  /* A table over a part of the state is not the baseline. It is printed, and the exit says so. */
  if (unreadable.length) process.exitCode = 2;
}
