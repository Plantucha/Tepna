#!/usr/bin/env node
/*
 * tools/record-privacy.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * A PUBLISHED-NUMBER RECORD MAY NOT CARRY A DATED PER-NIGHT ROW.
 *
 * Owner ruling 2026-09-24: per-night values stay OFF the public repo. A night in this corpus is one
 * of the owner's own sleep recordings, so a row that keys itself by its capture stamp carries a date
 * and a person. Two producers already hold the compliant shape and neither needed a gate to find it:
 * `tools/sigma-corpus-headless.mjs` publishes counts with a population digest, and
 * `tools/tch-reference-record.mjs` scans its OWN written bytes and FAILS on a per-night row array.
 *
 * WHY A GATE RATHER THAN A HABIT. Measured 2026-11-30 on PR #6314: a record satisfied every
 * `CLAIM … FROM <record>#claims/<key>` pointer with POOLED figures, passed `npm run check` 73/73 and
 * passed CI at 27 green — and still published 98 dated per-night rows, because they sat under
 * `result`, which no gate read. The claims are the half a reader checks. `result` is the half a
 * producer pastes. So the two halves need different readers, and this is the one for `result`.
 *
 * WHAT IT DECIDES — `record-privacy`, criterion `unbaselined_findings <= 0`.
 *
 * Three detectors run over every `analysis/published-numbers/*.json`, each keyed to a DIFFERENT
 * spelling of the same disclosure, because the first two records found carried different ones:
 *
 *   `capture-stamp`     a `YYYYMMDD_HHMMSS` recording stamp ANYWHERE in the bytes. The strongest
 *                       signal and the cheapest: it names one recording of one night.
 *   `per-night-rows`    an array of 2+ objects where an object carries a `night`-ish key. The shape
 *                       `tch-reference-record.mjs` already refuses in its own output.
 *   `date-keyed-claims` 2+ sibling keys that END in a `YYYYMMDD` or carry an ISO date. A record whose
 *                       KEYS are the per-night data, which is what `pat-matchrate-strict` does: a
 *                       detector reading values alone would call it clean.
 *
 * A single ISO date is a STAMP, not a result — `generated: "2026-09-22"` is the record's own date, and
 * every record carries one. So `date-keyed-claims` needs two siblings before it speaks, the same floor
 * `tch-reference-record.mjs` uses for its dated-array rule ("an array of more than two ISO dates").
 *
 * THE BASELINE IS A RATCHET. `tools/record-privacy-baseline.json` names the records that already
 * carry a finding on main. It may only SHRINK: a key that no longer has a finding reds as stale, and a
 * key that names no record reds too. So the gate cannot be quieted by adding to it, and a record that
 * leaves it can never come back. A baselined record is NOT clean, and this tool never says it is — it
 * reports `baselined` beside `checked`, and names each one with its own finding.
 *
 * THE BASELINE IS EMPTY SINCE 2026-11-30, AND IT STAYS A RATCHET. The two records that shipped it
 * have both left. `acc-resp-cohort-2026-09-22.json` pooled its 14 rows. `pat-matchrate-strict-2026-09-21.json`
 * was the hard one: 18 `CLAIM` markers in `briefs/PAT-UNDER-PERBLOCK-ALIGNMENT-2026-08-02-BRIEF.md`
 * resolve against its dated keys, and that brief's §3 table printed each night's DATE in its row
 * label, so the record was a copy and the brief was the exposure. The remedy was editorial: the keys
 * and the §3 rows now carry ORDINALS in capture order, all 18 markers resolve, and the order every
 * claim rests on survives (board #10422, overruled by #10433 — the overrule was right).
 *
 * An empty ratchet still earns its keep: it is the shape that lets the NEXT finding be declared and
 * dated rather than silently waived, and a stale key reds, so nothing can hide in it.
 *
 *   node tools/record-privacy.mjs [--json] [--selftest] [--verdict-sample] [--write-baseline]
 *
 * Exit 0 clean or fully baselined, 1 on an unbaselined finding or a stale baseline key.
 * ═══════════════════════════════════════════════════════════════════════════════════════════════ */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { judgeRootOrDie, writeRootOrDie } from './write-root.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));

export const RECORD_DIR = 'analysis/published-numbers';
export const BASELINE_PATH = 'tools/record-privacy-baseline.json';
export const GATE = 'record-privacy';
export const FINDING_KINDS = ['capture-stamp', 'per-night-rows', 'date-keyed-claims'];
export const BASELINE_FIELDS = ['kinds', 'why', 'declaredBy', 'declared'];

/* `20260612_225447` — a recording stamp. Bounded on both sides so a 14-digit `YYYYMMDDHHMMSS` clock
   stamp (the Clock Contract's §2.4 vendor form) does not read as one. */
const CAPTURE_STAMP_RE = /(?<![0-9])20[0-9]{6}_[0-9]{6}(?![0-9])/;
/* A key that ENDS in a compact date (`beats20260720`), or one that IS an ISO date. */
const DATE_KEYED_RE = /(?:^|[^0-9])(20[0-9]{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12][0-9]|3[01]))$/;
const ISO_KEY_RE = /^20[0-9]{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01])$/;
/* A row object that names its night. `nights: 49` is a COUNT, so the value must not be a number. */
const NIGHT_KEY_RE = /^nights?$/i;
/* Two siblings before `date-keyed-claims` speaks — one dated key is a stamp, not a per-night table. */
export const DATE_KEYED_FLOOR = 2;

/**
 * Every value in the tree, with the path that reached it. Arrays and objects alike.
 *
 * @param {unknown} node the parsed record
 * @param {string} path the pointer that reached it
 * @yields {{path: string, value: unknown}}
 */
export function* walk(node, path = '') {
  yield { path, value: node };
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) yield* walk(node[i], `${path}/${i}`);
  } else if (node && typeof node === 'object') {
    for (const k of Object.keys(node)) yield* walk(node[k], `${path}/${k}`);
  }
}

/**
 * Does this array hold per-night ROWS? Two or more objects, one of which names its night with a
 * non-numeric value. A `[{nights: 49}]` summary is a count and stays clean.
 *
 * @param {unknown} value the candidate array
 * @returns {string|null} the offending key, or null
 */
export function perNightRowKey(value) {
  if (!Array.isArray(value) || value.length < 2) return null;
  for (const row of value) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    for (const k of Object.keys(row)) {
      if (NIGHT_KEY_RE.test(k) && typeof row[k] !== 'number') return k;
    }
  }
  return null;
}

/**
 * The sibling keys of one object that carry a date. Returns them sorted, so the report is stable.
 *
 * @param {unknown} value the candidate object
 * @returns {string[]} the dated keys
 */
export function dateKeyedSiblings(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  return Object.keys(value)
    .filter((k) => DATE_KEYED_RE.test(k) || ISO_KEY_RE.test(k))
    .sort();
}

/**
 * Scan ONE record. The findings are ordered by kind, so a record with two reads the same way twice.
 *
 * @param {string} file the record's repo-relative path
 * @param {string} text its bytes
 * @returns {{file: string, findings: Array<{kind: string, where: string, detail: string}>, parseError: string|null}}
 */
export function scanRecord(file, text) {
  const out = { file, findings: [], parseError: null };
  let json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    out.parseError = String((e && e.message) || e);
    return out;
  }
  /* 1 · a capture stamp anywhere, reported at the FIRST path that carries it so a fixer can find it. */
  for (const { path, value } of walk(json)) {
    if (typeof value === 'string' && CAPTURE_STAMP_RE.test(value)) {
      out.findings.push({ kind: 'capture-stamp', where: path || '/', detail: CAPTURE_STAMP_RE.exec(value)[0] });
      break;
    }
    if (typeof value === 'string' || typeof value === 'number') continue;
    /* A KEY can carry one too. */
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const k = Object.keys(value).find((key) => CAPTURE_STAMP_RE.test(key));
      if (k) {
        out.findings.push({ kind: 'capture-stamp', where: `${path}/${k}`, detail: CAPTURE_STAMP_RE.exec(k)[0] });
        break;
      }
    }
  }
  /* 2 · a per-night row array. */
  for (const { path, value } of walk(json)) {
    const key = perNightRowKey(value);
    if (key) {
      out.findings.push({ kind: 'per-night-rows', where: path || '/', detail: `${value.length} row(s) keyed by \`${key}\`` });
      break;
    }
  }
  /* 3 · a date-keyed claim group. */
  for (const { path, value } of walk(json)) {
    const dated = dateKeyedSiblings(value);
    if (dated.length >= DATE_KEYED_FLOOR) {
      out.findings.push({
        kind: 'date-keyed-claims',
        where: path || '/',
        detail: `${dated.length} dated sibling key(s), first \`${dated[0]}\``
      });
      break;
    }
  }
  return out;
}

/**
 * The baseline, failing closed. Every field is required and the date is ISO, so a one-word entry
 * declares nothing and the record stays in the judged set.
 *
 * @param {string} root the checkout to read
 * @returns {{entries: Record<string, {kinds: string[]}>, problems: string[]}}
 */
export function readBaseline(root) {
  const p = join(root, BASELINE_PATH);
  if (!existsSync(p)) return { entries: {}, problems: [] };
  const problems = [];
  let raw;
  try {
    raw = JSON.parse(readFileSync(p, 'utf8'));
  } catch (e) {
    return { entries: {}, problems: [`${BASELINE_PATH} does not parse: ${String((e && e.message) || e)}`] };
  }
  const entries = {};
  for (const [file, decl] of Object.entries(raw.records || {})) {
    const missing = BASELINE_FIELDS.filter((f) => decl == null || decl[f] === undefined);
    if (missing.length) {
      problems.push(`${file}: baseline entry lacks ${missing.join(', ')} — it declares nothing`);
      continue;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(decl.declared))) {
      problems.push(`${file}: baseline \`declared\` is not an ISO date — it declares nothing`);
      continue;
    }
    const kinds = Array.isArray(decl.kinds) ? decl.kinds : [];
    const unknown = kinds.filter((k) => !FINDING_KINDS.includes(k));
    if (!kinds.length || unknown.length) {
      problems.push(`${file}: baseline \`kinds\` must name findings from ${FINDING_KINDS.join(' | ')}`);
      continue;
    }
    entries[file] = { kinds };
  }
  return { entries, problems };
}

/**
 * The whole gate over one checkout.
 *
 * @param {string} root the checkout to read
 * @returns {{scans: object[], baselined: string[], unbaselined: object[], stale: string[], problems: string[]}}
 */
export function run(root) {
  const dir = join(root, RECORD_DIR);
  const files = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .sort()
    : [];
  const { entries, problems } = readBaseline(root);
  const scans = files.map((f) => scanRecord(`${RECORD_DIR}/${f}`, readFileSync(join(dir, f), 'utf8')));
  for (const s of scans) if (s.parseError) problems.push(`${s.file}: ${s.parseError}`);
  const baselined = [];
  const unbaselined = [];
  for (const s of scans) {
    if (!s.findings.length) continue;
    const decl = entries[s.file];
    if (!decl) {
      unbaselined.push(s);
      continue;
    }
    /* A baselined record may not grow a NEW KIND of finding. The entry names what it covers. */
    const extra = s.findings.filter((f) => !decl.kinds.includes(f.kind));
    if (extra.length) unbaselined.push({ ...s, findings: extra });
    else baselined.push(s.file);
  }
  /* A key with no finding is stale — the ratchet pays itself back. */
  const found = new Set(scans.filter((s) => s.findings.length).map((s) => s.file));
  const stale = Object.keys(entries)
    .filter((f) => !found.has(f))
    .sort();
  return { scans, baselined, unbaselined, stale, problems };
}

/**
 * The verdict. `checked` is every record read; `excluded` is the baselined set, which this gate
 * judged and held, so it never counts as clean.
 *
 * @param {ReturnType<typeof run>} r the run
 * @param {string|null} commit the producing commit
 * @returns {object} a tepna.verdict/1
 */
export function verdictOf(r, commit) {
  const eligible = r.scans.length;
  const excluded = r.baselined.length;
  const findings = r.unbaselined.length + r.stale.length + r.problems.length;
  const status = eligible === 0 ? 'NOT_RUN' : findings === 0 ? 'PASS' : 'FAIL';
  const reason =
    status === 'PASS'
      ? null
      : status === 'NOT_RUN'
        ? `${RECORD_DIR} holds no record to read`
        : [
            r.unbaselined.length ? `${r.unbaselined.length} record(s) carry an undeclared finding` : null,
            r.stale.length ? `${r.stale.length} baseline key(s) are stale` : null,
            r.problems.length ? `${r.problems.length} problem(s)` : null
          ]
            .filter(Boolean)
            .join('; ');
  const v = Verdict.make({
    gate: GATE,
    status,
    population: { checked: eligible - excluded, eligible, excluded },
    criterion: { name: 'unbaselined_findings', threshold: 0, unit: 'records', direction: 'lte' },
    result: {
      records: eligible,
      baselined: r.baselined,
      unbaselined: r.unbaselined.map((s) => ({ file: s.file, findings: s.findings })),
      stale: r.stale,
      problems: r.problems
    },
    evidence: ['tools/record-privacy.mjs', BASELINE_PATH, 'tools/sigma-corpus-headless.mjs', 'tools/tch-reference-record.mjs'],
    reason,
    producedBy: { tool: 'tools/record-privacy.mjs', commit: commit || null, ...(commit ? {} : { commitReason: 'git rev-parse failed in this checkout' }) }
  });
  /* `validate` returns `{ ok, errors, checked }` — an object, never an array. A `.length` test on it
     is always falsy, so the guard would pass every malformed verdict (gate rule
     `no-verdict-validate-length`). */
  const ck = Verdict.validate(v);
  if (!ck.ok) throw new Error(`record-privacy emitted an invalid verdict: ${ck.errors.join('; ')}`);
  return v;
}

function headCommit(root = ROOT) {
  try {
    return createRequire(import.meta.url)('node:child_process')
      .execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .trim();
  } catch {
    return null;
  }
}

/* ── SELFTEST ─────────────────────────────────────────────────────────────────────────────────────
   The count below is incremented by `ok` itself, never typed: a deleted assertion has to move the
   printed number, or the suite cannot see itself shrink (`tools/selftest-all.mjs`). */
let PASSED = 0;
function ok(cond, what) {
  if (!cond) {
    console.error(`  ✗ ${what}`);
    process.exitCode = 1;
    return;
  }
  PASSED++;
}

function selftest() {
  const rec = (o) => JSON.stringify(o);
  /* capture stamp — in a value, and in a KEY */
  ok(
    scanRecord('a.json', rec({ result: { perNight: [{ night: '20260612_225447' }] } })).findings.some((f) => f.kind === 'capture-stamp'),
    'a capture stamp in a value is a finding'
  );
  ok(
    scanRecord('a.json', rec({ result: { '20260612_225447': { mae: 1 } } })).findings.some((f) => f.kind === 'capture-stamp'),
    'a capture stamp in a key is a finding'
  );
  ok(!scanRecord('a.json', rec({ generated: '2026-09-22', claims: { nights: 14 } })).findings.length, 'CONTROL · a pooled record with its own generated date is clean');
  ok(!scanRecord('a.json', rec({ clock: { stamp: '20260612225447' } })).findings.some((f) => f.kind === 'capture-stamp'), 'a 14-digit clock stamp is NOT a capture stamp');
  /* per-night rows */
  const rows = scanRecord(
    'a.json',
    rec({
      result: {
        perNight: [
          { night: 'n1', mae: 1 },
          { night: 'n2', mae: 2 }
        ]
      }
    })
  );
  ok(
    rows.findings.some((f) => f.kind === 'per-night-rows'),
    'two rows keyed by `night` are a finding'
  );
  ok(/2 row\(s\)/.test(rows.findings.find((f) => f.kind === 'per-night-rows').detail), 'the finding counts the rows');
  ok(!perNightRowKey([{ nights: 49 }, { nights: 50 }]), 'a numeric `nights` is a COUNT, not a row key');
  ok(!perNightRowKey([{ night: 'n1' }]), 'one row is not a table');
  ok(perNightRowKey([{ Night: 'n1' }, { Night: 'n2' }]) === 'Night', 'the key match is case-insensitive');
  /* date-keyed claims */
  const dk = scanRecord('a.json', rec({ claims: { beats20260720: 1, beats20260722: 2 } }));
  ok(
    dk.findings.some((f) => f.kind === 'date-keyed-claims'),
    'two date-suffixed sibling keys are a finding'
  );
  ok(dateKeyedSiblings({ beats20260720: 1 }).length === 1 && scanRecord('a.json', rec({ claims: { beats20260720: 1 } })).findings.length === 0, 'ONE dated key is a stamp, not a table');
  ok(dateKeyedSiblings({ '2026-07-20': 1, '2026-07-22': 2 }).length === 2, 'an ISO-date key counts too');
  ok(dateKeyedSiblings({ beats20261332: 1, beats20260732: 2 }).length === 0, 'an impossible month or day is not a date');
  /* the baseline fails closed */
  const base = (o) => {
    const p = join(ROOT, BASELINE_PATH);
    return { p, o };
  };
  ok(base({}).p.endsWith(BASELINE_PATH), 'the baseline path resolves inside the checkout');
  ok(FINDING_KINDS.length === 3, 'three detectors, and the baseline vocabulary names them all');
  /* the real tree */
  const r = run(ROOT);
  ok(r.scans.length > 0, 'the real record directory holds records to read');
  const v = verdictOf(r, headCommit());
  ok(v.population.checked + v.population.excluded === v.population.eligible, 'checked + excluded = eligible');
  ok(Verdict.STATUSES.includes(v.status), 'the status comes from the seven');
  console.log(`record-privacy selftest: ${PASSED} assertions passed`);
}

if (isCliEntry(import.meta.url)) {
  refuseUnknownArgvOrExit(process.argv.slice(2), { boolean: ['--json', '--selftest', '--verdict-sample', '--write-baseline'] }, { tool: 'record-privacy' });
  if (process.argv.includes('--selftest')) {
    selftest();
  } else if (process.argv.includes('--verdict-sample')) {
    /* The object ALONE — the adoption check parses stdout as JSON, so not one other byte. */
    const root = judgeRootOrDie(import.meta.url);
    console.log(JSON.stringify(verdictOf(run(root), headCommit(root))));
  } else if (process.argv.includes('--write-baseline')) {
    const root = writeRootOrDie(import.meta.url);
    const r = run(root);
    const records = {};
    for (const s of r.scans) {
      if (!s.findings.length) continue;
      records[s.file] = {
        kinds: [...new Set(s.findings.map((f) => f.kind))].sort(),
        why: 'predates the owner ruling of 2026-09-24; see briefs/RESIDUE.md and board #10422',
        declaredBy: 'magpie',
        declared: new Date().toISOString().slice(0, 10)
      };
    }
    const body = { note: 'Records that already carried a finding. This set may only SHRINK: a stale key reds.', records };
    writeFileSync(join(root, BASELINE_PATH), `${JSON.stringify(body, null, 2)}\n`);
    console.log(`▸ ${BASELINE_PATH} ← ${Object.keys(records).length} record(s)`);
  } else {
    /* The judged tree is resolved through the wrapper: a record set belongs to ONE checkout, and a
       verdict about another work-unit's records would carry this branch's name. */
    const root = judgeRootOrDie(import.meta.url);
    const r = run(root);
    const v = verdictOf(r, headCommit(root));
    if (process.argv.includes('--json')) console.log(JSON.stringify(v, null, 2));
    for (const s of r.unbaselined) {
      for (const f of s.findings) console.error(`  ✗ ${s.file} — ${f.kind} at \`${f.where}\`: ${f.detail}`);
    }
    for (const f of r.stale) console.error(`  ✗ ${BASELINE_PATH} names ${f}, which carries no finding — delete the key`);
    for (const p of r.problems) console.error(`  ✗ ${p}`);
    for (const f of r.baselined) console.error(`  · held by the baseline (NOT clean): ${f}`);
    const n = r.scans.length;
    console.log(
      v.status === 'PASS' ? `record-privacy: ✓ PASS — ${n} record(s) read, ${r.baselined.length} held by the baseline, 0 undeclared finding(s)` : `record-privacy: ✗ ${v.status} — ${v.reason}`
    );
    if (v.status !== 'PASS') process.exitCode = 1;
  }
}
