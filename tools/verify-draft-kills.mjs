#!/usr/bin/env node
// Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
//
// verify-draft-kills.mjs — does a drafted assertion, AS WRITTEN, actually kill its mutant?
//
// WHY. Every drafts file is stamped: "Every PROJECTION below was machine-verified to discriminate the
// real code from its mutant." That guarantee is enforced by `projectionDiscriminates`, which is
// CORRECT — but it runs over `(projection, c.orig, c.mutant)` recorded during PROBING, not over the
// assertion that is rendered. Measured 2026-09-19: `ECGCross.crossNight([])` with `n < 2` -> `n <= 2`
// ships as a draft, and that same guard REJECTS it when re-run on the call's real outputs ("both sides
// give null") — on a file with ZERO commits since the probe. A draft can carry the stamp and pin
// nothing.
//
// This closes the gap by checking the ARTIFACT instead of an intermediate: plant the mutant into the
// real source, run the drafted call, compare the drafted projection. 2 of 15 adopted drafts fail it,
// and both are non-discriminating BY CONSTRUCTION (a short-circuited disjunct; `0 < 2` vs `0 <= 2`) —
// neither fixable by re-recording. See QWEN-ENGINEERING-PROGRAM section 7-ter.
//
// FAILS CLOSED, ALWAYS. The journal truncates before/after to 100 chars, so the mutant is re-applied
// from LINE NUMBER + OPERATOR. If the operator's token is not UNIQUE on that line the draft is reported
// UNPLANTABLE and never SURVIVED — a first-occurrence replace is how a plant silently mutates a
// different function 2000 lines away, which happened while measuring this very defect. UNPLANTABLE and
// UNPAIRED are counted separately: they are not failures and they are not passes.
//
// A KILL NEEDS TWO VALUES. The unmutated run must reproduce the value that the draft records, and the
// mutated run must return a value that differs. A mutant that throws or runs out of time gave the
// assertion nothing to compare, so it is THREW or TIMEOUT. A baseline that does not reproduce is
// NOT_REPRODUCED: this realm is an imitation of the suite's, and a kill against a different baseline
// says nothing about the suite.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import vm from 'node:vm';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { buildRealm, draftsDir, readDrafts, suiteSerializer, verifyDraft } from './verify-drafts.mjs';

/* The journal packs `line | op | before | after` into one string with a NUL separator. Written as a
   char code so no control character ever appears in this source. */
const SEP = String.fromCharCode(0);

/** Source token each operator rewrites, and what it becomes. */
const OPS = {
  'bool || → &&': ['||', '&&'],
  'bool && → ||': ['&&', '||'],
  'eq === → !==': ['===', '!=='],
  'eq !== → ===': ['!==', '==='],
  'cmp < → <=': ['<', '<='],
  'cmp > → >=': ['>', '>='],
  'cmp <= → <': ['<=', '<'],
  'cmp >= → >': ['>=', '>']
};

/** Occurrences of `tok` in `line` that are NOT part of a longer operator containing it. */
export function tokenSites(line, tok) {
  const out = [];
  const longer = ['===', '!==', '<=', '>=', '==', '!=', '&&', '||', '<<', '>>'];
  for (let i = 0; i <= line.length - tok.length; i++) {
    if (line.slice(i, i + tok.length) !== tok) continue;
    let inside = false;
    for (const L of longer) {
      if (L === tok || !L.includes(tok)) continue;
      for (let s = Math.max(0, i - L.length + 1); s <= i; s++) {
        if (line.slice(s, s + L.length) === L && i >= s && i + tok.length <= s + L.length) {
          inside = true;
          break;
        }
      }
      if (inside) break;
    }
    if (!inside) out.push(i);
  }
  return out;
}

/** Apply one mutant to one line. Returns the new line, or a reason it refuses. */
export function plantOnLine(line, op) {
  if (op === 'num → 0') {
    const nums = [...line.matchAll(/(?<![\w.])\d+(?:\.\d+)?/g)].filter((m) => m[0] !== '0');
    if (nums.length !== 1) return { ok: false, why: 'num -> 0 needs exactly one non-zero literal, found ' + nums.length };
    return { ok: true, line: line.slice(0, nums[0].index) + '0' + line.slice(nums[0].index + nums[0][0].length) };
  }
  if (op === 'negate: drop !') {
    const sites = [...line.matchAll(/!(?![=])/g)];
    if (sites.length !== 1) return { ok: false, why: "drop ! needs exactly one '!', found " + sites.length };
    return { ok: true, line: line.slice(0, sites[0].index) + line.slice(sites[0].index + 1) };
  }
  const pair = OPS[op];
  if (!pair) return { ok: false, why: 'operator not supported: ' + op };
  const sites = tokenSites(line, pair[0]);
  if (sites.length !== 1) return { ok: false, why: "'" + pair[0] + "' is not unique on this line (" + sites.length + ' sites)' };
  return { ok: true, line: line.slice(0, sites[0]) + pair[1] + line.slice(sites[0] + pair[0].length) };
}

/** KEPT journal records for one module: { line, op, beforePrefix, projection }. */
export function readJournal(dir, mod, { read = readFileSync, exists = existsSync } = {}) {
  const p = join(dir, mod + '.draft-journal.jsonl');
  if (!exists(p)) return [];
  const out = [];
  for (const l of String(read(p, 'utf8')).split('\n')) {
    if (!l.trim()) continue;
    let r;
    try {
      r = JSON.parse(l);
    } catch {
      continue;
    }
    if (r.v !== 'KEPT' || typeof r.k !== 'string') continue;
    const f = r.k.split(SEP);
    if (f.length < 4) continue;
    out.push({ line: Number(f[0]), op: f[1], beforePrefix: f[2], projection: r.projection });
  }
  return out;
}

/** Pair a parsed draft with its journal record. The draft comment TRUNCATES `before`, so match on the
    operator AND the projection AND a prefix overlap — never on the projection alone, which repeats
    within a file. A pairing that is not unique returns null and the draft is reported UNPAIRED. */
export function pairDraft(d, journal) {
  const m = String(d.mutant).match(/^(.*?)\s+@\s+([\s\S]*)$/);
  if (!m) return null;
  const op = m[1].trim();
  const before = m[2].trim();
  const cands = journal.filter((j) => j.op === op && j.projection === d.projection && (j.beforePrefix.startsWith(before.slice(0, 40)) || before.startsWith(j.beforePrefix.slice(0, 40))));
  return cands.length === 1 ? cands[0] : null;
}

/** → `{ ok: true, value }`, or `{ ok: false, v: 'THREW' | 'TIMEOUT', why }`. A failure is never a value. */
export const evalIn = (ctx, call, proj, timeout = 5000) => {
  try {
    const value = vm.runInContext('(function(){var out=' + call + ';return JSON.stringify(' + proj + ');})()', ctx, { timeout });
    return { ok: true, value };
  } catch (e) {
    return { ok: false, v: e && e.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' ? 'TIMEOUT' : 'THREW', why: String(e && e.message).slice(0, 80) };
  }
};

/* `realmOf({ readFile })` builds the realm, so a caller that holds the suite's loader can pass it. */
const BUCKETS = ['KILLED', 'SURVIVED', 'THREW', 'TIMEOUT', 'NOT_REPRODUCED', 'UNPLANTABLE', 'UNPAIRED', 'UNPARSED'];
export const tally = (rows) => Object.fromEntries(BUCKETS.map((b) => [b, rows.filter((r) => r.v === b).length]));
const tallyText = (t) => BUCKETS.map((b) => b + ' ' + t[b]).join(' · ');

export function checkFile(root, dir, file, { log = console.log, realmOf = (o) => buildRealm(root, o), ser = suiteSerializer(), timeout = 5000 } = {}) {
  const mod = file.replace(/\.drafts\.js$/, '');
  const { drafts, unparsed } = readDrafts(readFileSync(join(dir, file), 'utf8'));
  const journal = readJournal(dir, mod);
  const base = realmOf({});
  const rows = unparsed.map((u) => ({ v: 'UNPARSED', call: u.mutant, why: u.reason }));
  for (const d of drafts) {
    const j = pairDraft(d, journal);
    if (!j) {
      rows.push({ v: 'UNPAIRED', call: d.call });
      continue;
    }
    const recorded = verifyDraft(base.ctx, ser, d);
    if (recorded.bucket !== 'VERIFIED') {
      rows.push({
        v: 'NOT_REPRODUCED',
        call: d.call,
        why: 'the unmutated call gives ' + String(recorded.got ?? recorded.reason).slice(0, 60) + ', the draft records ' + String(d.expected).slice(0, 40)
      });
      continue;
    }
    const want = evalIn(base.ctx, d.call, d.projection, timeout);
    let planted = null;
    const rf = (p, enc) => {
      const t = readFileSync(p, enc);
      if (basename(String(p)) !== mod) return t;
      const L = t.split('\n');
      const cur = L[j.line - 1] ?? '';
      /* 🔴 THE LINE NUMBER IS FROM PROBE TIME AND THE FILE MAY HAVE MOVED SINCE. Confirm the line
         still carries the recorded text before mutating it. Without this the plant lands on a
         DIFFERENT line that happens to be mutatable, and the run reports a false SURVIVED — which is
         exactly the defect this tool exists to detect, committed by the tool. Caught by the
         known-answer test: `parseDeviceHR(0)` read SURVIVED against a hand-measured KILL, because
         `ecgdex-dsp.js` has changed since 2026-08-27 while `ecgdex-cross.js` has not. */
      const anchor = String(j.beforePrefix).trim().slice(0, 40);
      if (anchor && !cur.includes(anchor)) {
        planted = 'line ' + j.line + ' no longer carries the probed text — the file moved since drafting';
        return t;
      }
      const r = plantOnLine(cur, j.op);
      if (!r.ok) {
        planted = r.why;
        return t;
      }
      planted = true;
      L[j.line - 1] = r.line;
      return L.join('\n');
    };
    const got = evalIn(realmOf({ readFile: rf }).ctx, d.call, d.projection, timeout);
    if (planted !== true) {
      rows.push({ v: 'UNPLANTABLE', call: d.call, why: planted || 'line absent' });
      continue;
    }
    const bad = !want.ok ? { v: 'NOT_REPRODUCED', why: 'the unmutated call: ' + want.why } : !got.ok ? got : null;
    if (bad) {
      rows.push({ v: bad.v, call: d.call, why: bad.why });
      continue;
    }
    rows.push({ v: got.value !== want.value ? 'KILLED' : 'SURVIVED', call: d.call, proj: d.projection, want: want.value, line: j.line, op: j.op });
  }
  for (const r of rows) {
    if (r.v === 'SURVIVED') log('  SURVIVED  ' + r.call + ' -> ' + r.proj + '  (line ' + r.line + ', ' + r.op + ')  both give ' + String(r.want).slice(0, 40));
    else if (r.v === 'UNPAIRED') log('  UNPAIRED  ' + r.call + ' - no single journal record matches');
    else if (r.v !== 'KILLED') log('  ' + r.v + ' ' + r.call + ' - ' + r.why);
  }
  const counts = tally(rows);
  log(file + ': ' + tallyText(counts));
  return { counts, rows };
}

export function selftest() {
  let p = 0;
  let f = 0;
  const ok = (n, c, d) => {
    if (c) {
      p++;
      console.log('  ✓ ' + n);
    } else {
      f++;
      console.log('  ✗ ' + n + (d ? ' - ' + d : ''));
    }
  };
  ok('tokenSites does not match "<" inside "<="', tokenSites('a <= b', '<').length === 0, JSON.stringify(tokenSites('a <= b', '<')));
  ok('tokenSites finds a bare "<"', tokenSites('a < b', '<').length === 1);
  ok('two bare "<" on a line -> plantOnLine REFUSES', plantOnLine('a < b && c < d', 'cmp < → <=').ok === false);
  ok('plantOnLine rewrites a unique "<"', plantOnLine('if (n < 2) x', 'cmp < → <=').line === 'if (n <= 2) x');
  ok('plantOnLine refuses "||" appearing twice', plantOnLine('a || b || c', 'bool || → &&').ok === false);
  ok('num -> 0 refuses when two literals are present', plantOnLine('f(20, 260)', 'num → 0').ok === false);
  ok('num -> 0 rewrites a single literal', plantOnLine('hr < 20', 'num → 0').line === 'hr < 0');
  ok('num -> 0 ignores an existing 0', plantOnLine('a[0] < 20', 'num → 0').line === 'a[0] < 0');
  ok('drop ! refuses two negations', plantOnLine('!a && !b', 'negate: drop !').ok === false);
  ok('drop ! rewrites a single negation', plantOnLine('!isFinite(x)', 'negate: drop !').line === 'isFinite(x)');
  ok('an unsupported operator refuses rather than guessing', plantOnLine('a', 'mystery op').ok === false);
  ok('readJournal on a missing directory returns [] rather than throwing', readJournal('/nonexistent-dir', 'x').length === 0);
  /* A draft whose journal match is ambiguous must be UNPAIRED, never silently paired to the first. */
  const dup = [
    { line: 1, op: 'cmp < → <=', beforePrefix: 'if (n < 2) return A', projection: 'out.x' },
    { line: 9, op: 'cmp < → <=', beforePrefix: 'if (n < 2) return A', projection: 'out.x' }
  ];
  ok('an ambiguous journal match returns null (UNPAIRED), never the first', pairDraft({ mutant: 'cmp < → <=  @ if (n < 2) return A', projection: 'out.x' }, dup) === null);
  /* END TO END, over one planted module. The realm is a stand-in that reads the module through the same
     `readFile` override, so the plant, the two runs and the bucket are the shipped ones. */
  const d0 = mkdtempSync(join(tmpdir(), 'verify-draft-kills-'));
  try {
    const src = [
      'var M = {};',
      'M.lim = function (n) { if (n < 2) return 7; return 8; };',
      'M.boom = function (n) { if (n < 2) return n; throw new Error("planted"); };',
      'M.spin = function (n) { while (!n) n = 1; return n; };'
    ];
    const rec = (line, op, before, projection) => JSON.stringify({ v: 'KEPT', k: [line, op, before, 'x'].join(SEP), projection });
    const draft = (op, before, call, want) =>
      '/* mutant: ' + op + '  @ ' + before + '\n   prose */\n  {\n    const out = ' + call + ';\n    T.eq("l", JSON.stringify(out), ' + JSON.stringify(JSON.stringify(want)) + ');\n  }\n';
    const OP = 'cmp < → <=';
    const drive = (line, call, want, op = OP) => {
      const root = join(d0, 'r' + line + want + call.length);
      mkdirSync(root);
      writeFileSync(join(root, 'm.js'), src.join('\n'));
      writeFileSync(join(root, 'm.js.draft-journal.jsonl'), rec(line, op, src[line - 1], 'out') + '\n');
      writeFileSync(join(root, 'm.js.drafts.js'), draft(op, src[line - 1], call, want));
      const realmOf = ({ readFile = readFileSync } = {}) => {
        const ctx = vm.createContext({});
        vm.runInContext(readFile(join(root, 'm.js'), 'utf8'), ctx);
        return { ctx };
      };
      const r = checkFile(root, root, 'm.js.drafts.js', { log: () => {}, realmOf, timeout: 300 });
      return r.rows.map((x) => x.v).join(',');
    };
    const is = (n, got, want) => ok(n + ' -> ' + want, got === want, got);
    is('CONTROL: two values that differ', drive(2, 'M.lim(2)', 8), 'KILLED');
    is('CONTROL: two equal values', drive(2, 'M.lim(1)', 7), 'SURVIVED');
    is('a mutant that throws gave no value', drive(3, 'M.boom(1)', 1, 'num → 0'), 'THREW');
    is('a mutant that never ends gave no value', drive(4, 'M.spin(1)', 1, 'negate: drop !'), 'TIMEOUT');
    is('a baseline that gives another value than the draft records', drive(2, 'M.lim(5)', 99), 'NOT_REPRODUCED');
    is('a baseline that throws', drive(2, 'M.none(5)', 8), 'NOT_REPRODUCED');
  } finally {
    rmSync(d0, { recursive: true, force: true });
  }
  console.log(f === 0 ? '\n✓ all ' + p + ' selftests passed' : '\n✗ selftest - ' + p + ' passed, ' + f + ' failed');
  return f === 0 ? 0 : 1;
}

/* `--dir <path>` and `--file <fragment>`, NOT the equals form. See the note in
   `tools/screen-draft-inputs.mjs`: `tools/argv-guard.mjs` refuses `--flag=value` by construction, and
   no caller in the tree wrote either spelling. */
const valueOf = (argv, k) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : null;
};

export function main(argv = []) {
  if (argv.includes('--selftest')) return selftest();
  const root = process.cwd();
  const dir = valueOf(argv, '--dir') || draftsDir(root);
  const only = valueOf(argv, '--file');
  if (!existsSync(dir)) {
    console.error('✗ no drafts directory: ' + dir + ' — nothing was checked.');
    return 2;
  }
  let files = readdirSync(dir).filter((x) => x.endsWith('.drafts.js'));
  if (only) files = files.filter((x) => x.includes(only));
  const rows = files.flatMap((f) => checkFile(root, dir, f).rows);
  if (!rows.length) {
    console.error('✗ ' + files.length + ' drafts file(s)' + (only ? ' match ' + JSON.stringify(only) : '') + ' under ' + dir + ', and they hold no draft — nothing was checked.');
    return 2;
  }
  const t = tally(rows);
  const decided = t.KILLED + t.SURVIVED;
  console.log('\nTOTAL  ' + tallyText(t) + '  (' + decided + ' of ' + rows.length + ' decided)');
  console.log('REALM  tool-local, APPROXIMATE: an imitation of the suite realm. NOT_REPRODUCED names a draft whose value it does not give.');
  console.log("SURVIVED = the drafted assertion does NOT kill its mutant; the header's guarantee does not hold for it.");
  console.log('Every other count is NOT a pass: no two values were compared, and the row says why.');
  if (!argv.includes('--strict')) return 0;
  return t.SURVIVED > 0 ? 1 : decided ? 0 : 2;
}

if (isCliEntry(import.meta.url)) {
  /* EVERY FLAG THIS TOOL READS, DECLARED, and only at the CLI entry so `main` stays callable from the
     suite. The probe in `tools/argv-survey.mjs` read this tool as IGNORES: `--filee x` verified every
     draft in the journal and reported a TOTAL line for a population the caller did not ask for. */
  refuseUnknownArgvOrExit(process.argv.slice(2), { valued: ['--dir', '--file'], boolean: ['--selftest', '--strict'] }, { tool: 'verify-draft-kills' });
  process.exit(main(process.argv.slice(2)));
}
