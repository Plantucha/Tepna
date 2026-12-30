/*
 * tools/trio-eligible-nights.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * THE TRIO-ELIGIBLE NIGHT POPULATION, PRODUCED FROM THE COMMITTED TREE.
 *
 * `analysis/tri_device_nights.json` sourced CLAUDE.md's headline trio figure and nothing in the tree
 * wrote it: 20 night names and `count: 20`, no criterion, no population block, no producer, one commit
 * (`e518581530`, 2026-07-06, the squashed suite import). The sourced-claim resolver walks the pointer
 * and requires a number, so a green gate proved that the prose copies the artifact and said nothing
 * about whether the artifact matches the corpus. It did not: the committed folds carry 17 three-node
 * nights inside the claimed 2026-06-10 → 2026-07-05 window, four claimed nights fold two devices, and
 * 2026-07-04 folds three ways and is absent from the list (row
 * `2026-10-25-the-trio-eligible-claim-resolves-to-an-unproduced-list`).
 *
 * This tool is that artifact's producer. It writes the night NAMES beside the criterion that selects
 * them, so the published count is read off a list a reader can open rather than re-typed.
 *
 * TWO INSTRUMENTS, HELD EQUAL.
 *   fold   each night's own `.trio-stamp`, written by `tools/trio-batch.mjs` for a night its planner
 *          ACCEPTED (three-way nocturnal overlap ≥ 1 h). The stamp names the nodes it folded.
 *   tree   the three trio node-exports actually tracked in that night's folder.
 * A night counts only when both say yes, and a night where they DISAGREE reds this tool: the fold's
 * record of what it accepted and the tree's content are the same fact published twice, and a published
 * count over two instruments that drifted is the shape this artifact already shipped once.
 *
 * THE POPULATION IS THE TRACKED TREE. `git ls-files` is the authority, so an untracked local night
 * cannot move a published figure, and a clean clone and CI measure the same corpus.
 *
 * `PpgDexFinger_<night>.node-export.json` is NOT the PpgDex leg — 74 nights carry one and the stamps
 * never name it. Node names are matched whole for that reason.
 *
 * Usage
 *   node tools/trio-eligible-nights.mjs             write analysis/tri_device_nights.json
 *   node tools/trio-eligible-nights.mjs --check     recompute and compare, exit 1 on drift
 *   node tools/trio-eligible-nights.mjs --json      print the tepna.verdict/1 object, write nothing
 *   node tools/trio-eligible-nights.mjs --selftest  known answers over synthetic path lists, no I/O
 *
 * THE WRITE READING (§3 of `WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md`). A run with no flags rewrites
 * `analysis/tri_device_nights.json`, a TRACKED artifact that `CLAUDE.md` sources a CLAIM from and the
 * suite holds against its producer. A run launched from another worktree would write it into a tree no
 * PR of this unit carries. It resolves the write tree through `writeRootOrDie` at the write site.
 * `--selftest` reads no tree and keeps its reach.
 *
 * THE JUDGE READING (§6 of the same brief). `--check` and `--json` count the tracked folders of the tree
 * this file resolves. A run launched from another worktree called the artifact current for a tree it never
 * read. Each run except `--selftest` and `--help` now refuses with exit 2.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './argv-guard.mjs';
import { readFoldIndex } from './trio-fold-index.mjs';
import { judgeRootOrDie, writeRootOrDie } from './write-root.mjs';

let ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_REL = 'analysis/tri_device_nights.json';
const CORPUS_REL = 'uploads/trio';
const Verdict = createRequire(import.meta.url)('../verdict.js');

/* The three legs of the trio. The stamp names exactly these on all 90 stamped nights. */
export const TRIO_NODES = ['ECGDex', 'OxyDex', 'PpgDex'];

/* The window the CLAIM is about, from CLAUDE.md §🎙️ — the tri-device capture run. The corpus holds
   nights on both sides of it (147 folders in all), so the window is part of the criterion, not a view. */
export const WINDOW = { from: '2026-06-10', to: '2026-07-05' };

const NIGHT_PATH = /^uploads\/trio\/(\d{4}-\d{2}-\d{2})\/(.+)$/;
const EXPORT_NAME = /^([A-Za-z]+)_(\d{4}-\d{2}-\d{2})\.node-export\.json$/;

const inWindow = (night) => night >= WINDOW.from && night <= WINDOW.to;

/* The reasons a tracked path under the corpus root contributes nothing to any night. Each one is
   COUNTED: a file dropped with no counter is a file nobody can ask about afterwards, and three of
   these four were silent `continue`s. */
export const DROP_REASONS = ['path-not-a-night', 'export-name-unmatched', 'node-not-trio', 'node-duplicate'];

/* The reasons a night folder is not trio-eligible. `fold-*` is the stamp's verdict and `tree-*` is
   the tracked content, so one night can carry both. `fold-unreadable` is NOT here: a night whose
   stamp did not parse is EXCLUDED, not rejected — see `verdictFor`. */
export const REJECT_REASONS = ['fold-absent', 'fold-nodes-short', 'tree-nodes-short'];

/* PURE. `paths` is a tracked-path list; `stamps` maps a night to its parsed `.trio-stamp` (or null).
   Every rejection is counted and named, because a population that only reports its accepted members
   cannot be audited against the tree it came from. */
export function classify(paths, stamps = {}) {
  const per = new Map();
  const misdated = [];
  const dropped = {};
  for (const r of DROP_REASONS) dropped[r] = 0;
  const night = (n) => {
    if (!per.has(n)) per.set(n, { night: n, nodes: [], stamped: false });
    return per.get(n);
  };
  for (const p of paths || []) {
    const m = NIGHT_PATH.exec(p);
    if (!m) {
      dropped['path-not-a-night'] += 1;
      continue;
    }
    const rec = night(m[1]);
    if (m[2] === '.trio-stamp') {
      rec.stamped = true;
      continue;
    }
    const e = EXPORT_NAME.exec(m[2]);
    if (!e) {
      dropped['export-name-unmatched'] += 1;
      continue;
    }
    /* A node-export whose own name dates it to another night is not evidence about this one. */
    if (e[2] !== m[1]) {
      misdated.push(p);
      continue;
    }
    if (TRIO_NODES.indexOf(e[1]) < 0) {
      dropped['node-not-trio'] += 1;
      continue;
    }
    if (rec.nodes.indexOf(e[1]) >= 0) {
      dropped['node-duplicate'] += 1;
      continue;
    }
    rec.nodes.push(e[1]);
  }
  const nights = [...per.values()].sort((a, b) => (a.night < b.night ? -1 : a.night > b.night ? 1 : 0));
  const out = [];
  for (const rec of nights) {
    const st = stamps[rec.night] || null;
    const unreadable = !!(st && st.unreadable === true);
    const stampNodes = st && Array.isArray(st.nodes) ? st.nodes.slice() : null;
    /* `null` ⇒ the fold instrument said nothing for this night. A `false` would publish an
       unreadable file as a refusal, and the night would then read as a DISAGREEMENT with the tree. */
    const fold = unreadable ? null : rec.stamped && !!stampNodes && TRIO_NODES.every((n) => stampNodes.indexOf(n) >= 0);
    const tree = TRIO_NODES.every((n) => rec.nodes.indexOf(n) >= 0);
    const reasons = [];
    if (fold === null) reasons.push('fold-unreadable');
    else if (!rec.stamped) reasons.push('fold-absent');
    else if (!fold) reasons.push('fold-nodes-short');
    if (!tree) reasons.push('tree-nodes-short');
    out.push({ night: rec.night, fold, tree, accepted: fold === true && tree, reasons, nodes: rec.nodes.slice().sort(), stampNodes });
  }
  const accepted = out.filter((r) => r.accepted).map((r) => r.night);
  /* A night the fold could not speak for is neither accepted nor rejected — it is EXCLUDED, and the
     population block carries it there. */
  const unjudged = out.filter((r) => r.fold === null).map((r) => r.night);
  const rejectedNights = out.filter((r) => !r.accepted && r.fold !== null).map((r) => ({ night: r.night, reasons: r.reasons.slice(), nodes: r.nodes.slice(), stampNodes: r.stampNodes }));
  const rejectedByReason = {};
  for (const r of REJECT_REASONS) rejectedByReason[r] = 0;
  for (const r of rejectedNights) for (const why of r.reasons) if (rejectedByReason[why] != null) rejectedByReason[why] += 1;
  return {
    nights: out,
    accepted,
    rejected: rejectedNights.length,
    rejectedNights,
    rejectedByReason,
    unjudged,
    dropped,
    disagreements: out.filter((r) => r.fold !== null && r.fold !== r.tree).map((r) => ({ night: r.night, fold: r.fold, tree: r.tree, nodes: r.nodes })),
    misdated,
    window: accepted.filter(inWindow)
  };
}

/* PURE. The verdict object, from a classification plus the two volatile fields. */
export function verdictFor(c, { commit = null, at = new Date().toISOString() } = {}) {
  const bad = c.disagreements.length + c.misdated.length;
  const unjudged = c.unjudged || [];
  const dropped = c.dropped || {};
  const droppedTotal = Object.keys(dropped).reduce((sum, k) => sum + dropped[k], 0);
  /* The population comes off the classifier, every member of it. It read `checked: eligible` with a
     constant `excluded: 0`, which is the arithmetic of a tool that never excluded anything saying so
     by hand rather than by measurement. */
  const eligible = c.nights.length;
  const excluded = unjudged.length;
  const checked = eligible - excluded;
  /* An EMPTY accepted list is the examined-nothing shape, and PASS cannot state it: the published
     corpus would be a count of 0 under a green verdict. UNKNOWN is the mapping the verdict contract
     gives for a criterion that could not be evaluated (§3b wave 3: `ok` over an empty list is
     UNKNOWN, never SHORTFALL — SHORTFALL is a headline met with a tail missed). */
  const status = bad ? 'FAIL' : excluded || checked === 0 || !c.accepted.length ? 'UNKNOWN' : 'PASS';
  const reason = c.disagreements.length
    ? `${c.disagreements.length} night(s) where the fold stamp and the tracked exports disagree: ` + c.disagreements.map((d) => `${d.night} (fold ${d.fold}, tree ${d.tree})`).join(', ')
    : c.misdated.length
      ? `${c.misdated.length} node-export(s) dated to another night: ${c.misdated.join(', ')}`
      : excluded
        ? `${excluded} night(s) whose .trio-stamp did not parse, so the fold instrument said nothing about them: ${unjudged.join(', ')}`
        : checked === 0
          ? `no night folder under ${CORPUS_REL} is tracked, so there was nothing to judge`
          : !c.accepted.length
            ? `0 of ${checked} tracked night(s) are trio-eligible, so the published population is empty`
            : null;
  return {
    schema: 'tepna.verdict/1',
    gate: 'trio-eligible-nights',
    status,
    scope: 'internal',
    population: { checked, eligible, excluded },
    criterion: { name: 'trio_fold_accepted_nodes', threshold: TRIO_NODES.length, unit: 'node-exports', direction: 'gte' },
    result: {
      accepted: c.accepted.length,
      rejected: c.rejected,
      rejectedNights: c.rejectedNights || [],
      rejectedByReason: c.rejectedByReason || {},
      unjudged: unjudged.slice(),
      droppedFiles: { ...dropped, total: droppedTotal },
      window: { from: WINDOW.from, to: WINDOW.to, count: c.window.length, nights: c.window.slice() },
      corpus: { count: c.accepted.length, nights: c.accepted.slice() },
      disagreements: c.disagreements,
      misdated: c.misdated.slice()
    },
    evidence: ['tools/trio-eligible-nights.mjs', 'uploads/trio/<night>/.trio-stamp', 'uploads/trio/<night>/{ECGDex,OxyDex,PpgDex}_<night>.node-export.json'],
    reason,
    producedBy: { tool: 'tools/trio-eligible-nights.mjs', commit, ...(commit ? {} : { commitReason: 'not run inside a git tree' }) },
    at
  };
}

/* The volatile fields, dropped — what `--check` compares and what a reviewer diffs. */
export const stableText = (v) => JSON.stringify({ ...v, at: null, producedBy: null }, null, 2);

function tracked() {
  const out = execFileSync('git', ['ls-files', '-z', '--', CORPUS_REL], { cwd: ROOT, maxBuffer: 128 * 1024 * 1024 });
  const listed = out.toString('utf8').split('\0').filter(Boolean);
  if (listed.length) return { paths: listed, readStamp: (p) => readFileSync(join(ROOT, p), 'utf8') };
  /* The folds can leave git. Then the committed index answers with the same paths and stamps. */
  const index = readFoldIndex(ROOT);
  return { paths: index ? index.paths : [], readStamp: (p) => index.stampText(p) };
}

function readStamps(paths, readStamp) {
  const out = {};
  for (const p of paths) {
    const m = NIGHT_PATH.exec(p);
    if (!m || m[2] !== '.trio-stamp') continue;
    try {
      out[m[1]] = JSON.parse(readStamp(p));
    } catch (_e) {
      /* ∅ — unparseable is the fold instrument SAYING NOTHING, and it is marked as that. It read as
         `{}` here before, which `classify` could not tell from a stamp that named no node, so the
         tool published its own unreadable file as the fold's refusal. */
      out[m[1]] = { unreadable: true };
    }
  }
  return out;
}

function headCommit() {
  try {
    return (
      execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] })
        .toString()
        .trim() || null
    );
  } catch (_e) {
    return null;
  }
}

function build() {
  const { paths, readStamp } = tracked();
  const c = classify(paths, readStamps(paths, readStamp));
  const v = verdictFor(c, { commit: headCommit() });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error(`trio-eligible-nights: the verdict is invalid under verdict.js — ${chk.errors.join(' | ')}`);
  return { c, v };
}

function selftest() {
  let fails = 0;
  let legs = 0;
  const ok = (what, got, want) => {
    legs += 1;
    const g = JSON.stringify(got);
    const w = JSON.stringify(want);
    if (g === w) console.log(`  ok   ${what}`);
    else {
      fails += 1;
      console.log(`  FAIL ${what}\n       got  ${g}\n       want ${w}`);
    }
  };
  const three = (n) => [
    `uploads/trio/${n}/.trio-stamp`,
    `uploads/trio/${n}/ECGDex_${n}.node-export.json`,
    `uploads/trio/${n}/OxyDex_${n}.node-export.json`,
    `uploads/trio/${n}/PpgDex_${n}.node-export.json`
  ];
  const S = (n) => ({ [n]: { nodes: TRIO_NODES.slice() } });

  let c = classify(three('2026-06-10'), S('2026-06-10'));
  ok('a stamped three-export night is accepted', c.accepted, ['2026-06-10']);
  ok('…and lands in the window', c.window, ['2026-06-10']);
  ok('…with no disagreement', c.disagreements.length, 0);

  /* THE TRAP: a fourth node whose name STARTS with a trio node name. */
  c = classify(
    [
      `uploads/trio/2026-07-17/.trio-stamp`,
      `uploads/trio/2026-07-17/ECGDex_2026-07-17.node-export.json`,
      `uploads/trio/2026-07-17/OxyDex_2026-07-17.node-export.json`,
      `uploads/trio/2026-07-17/PpgDexFinger_2026-07-17.node-export.json`
    ],
    S('2026-07-17')
  );
  ok('PpgDexFinger is not the PpgDex leg', c.accepted, []);
  ok('…and the stamp-vs-tree split is a DISAGREEMENT, not a quiet rejection', c.disagreements.length, 1);

  c = classify(
    three('2026-06-13').filter((p) => !/ECGDex/.test(p)),
    S('2026-06-13')
  );
  ok('a two-device night is rejected', c.accepted, []);
  ok(
    '…and reds as a disagreement (the fold claims three)',
    c.disagreements.map((d) => d.night),
    ['2026-06-13']
  );

  c = classify(
    three('2026-07-04').filter((p) => !/\.trio-stamp$/.test(p)),
    {}
  );
  ok('an unstamped three-export night is rejected', c.accepted, []);
  ok('…and reds as a disagreement (the tree carries three, the fold never judged it)', c.disagreements.length, 1);

  c = classify(three('2026-06-11').concat([`uploads/trio/2026-06-11/PpgDex_2026-06-12.node-export.json`]), S('2026-06-11'));
  ok('an export dated to another night is counted as misdated', c.misdated, ['uploads/trio/2026-06-11/PpgDex_2026-06-12.node-export.json']);
  ok('…and does not disturb the night it sits in', c.accepted, ['2026-06-11']);

  c = classify(three('2026-07-19'), S('2026-07-19'));
  ok('a night outside the window counts in the corpus only', [c.accepted.length, c.window.length], [1, 0]);

  /* ── EVERY DROPPED FILE IS COUNTED (batch 102 A2) ──────────────────────────────────────────── */
  c = classify(
    three('2026-06-10').concat([
      'uploads/trio/README.md',
      'uploads/trio/2026-06-10/notes.txt',
      'uploads/trio/2026-06-10/PpgDexFinger_2026-06-10.node-export.json',
      'uploads/trio/2026-06-10/ECGDex_2026-06-10.node-export.json'
    ]),
    S('2026-06-10')
  );
  ok('a path that is not a night folder is counted', c.dropped['path-not-a-night'], 1);
  ok('a file that is not a node-export is counted', c.dropped['export-name-unmatched'], 1);
  ok('a node outside the trio is counted, not silently skipped', c.dropped['node-not-trio'], 1);
  ok('a second export of the same node is counted too', c.dropped['node-duplicate'], 1);
  ok('…and the night itself is still accepted', c.accepted, ['2026-06-10']);

  /* ── EVERY REJECTED NIGHT NAMES ITS REASON (batch 102 A1) ──────────────────────────────────── */
  c = classify(
    three('2026-06-13').filter((p2) => !/ECGDex/.test(p2)),
    S('2026-06-13')
  );
  ok(
    'a two-export night is published with its reason',
    c.rejectedNights.map((r) => [r.night, r.reasons]),
    [['2026-06-13', ['tree-nodes-short']]]
  );
  ok('…and the rejected count is that list length, not a subtraction', c.rejected, c.rejectedNights.length);
  c = classify(
    three('2026-07-04').filter((p2) => !/\.trio-stamp$/.test(p2)),
    {}
  );
  ok(
    'an unstamped night names the fold, not the tree',
    c.rejectedNights.map((r) => r.reasons),
    [['fold-absent']]
  );
  c = classify([`uploads/trio/2026-07-05/.trio-stamp`, `uploads/trio/2026-07-05/OxyDex_2026-07-05.node-export.json`], { '2026-07-05': { nodes: ['OxyDex'] } });
  ok(
    'a night short on both instruments carries both reasons',
    c.rejectedNights.map((r) => r.reasons),
    [['fold-nodes-short', 'tree-nodes-short']]
  );
  ok('…and the per-reason counts are the classifier\u2019s own', c.rejectedByReason, { 'fold-absent': 0, 'fold-nodes-short': 1, 'tree-nodes-short': 1 });

  /* ── AN UNREADABLE STAMP IS SILENCE, NOT A REFUSAL (∅) ────────────────────────────────────── */
  c = classify(three('2026-06-14'), { '2026-06-14': { unreadable: true } });
  ok(
    'a stamp that did not parse leaves the fold null',
    c.nights.map((r) => r.fold),
    [null]
  );
  ok('…so the night is not a disagreement with the tree', c.disagreements.length, 0);
  ok('…and it is neither accepted nor rejected', [c.accepted.length, c.rejected], [0, 0]);
  ok('…it is unjudged, by name', c.unjudged, ['2026-06-14']);
  const vUnj = verdictFor(c, { commit: 'deadbeef', at: '2026-01-01T00:00:00Z' });
  ok('…the verdict is UNKNOWN, never PASS over a silent instrument', vUnj.status, 'UNKNOWN');
  ok('…the population carries it as EXCLUDED, measured', [vUnj.population.checked, vUnj.population.excluded, vUnj.population.eligible], [0, 1, 1]);
  ok('…the reason names the night', /2026-06-14/.test(String(vUnj.reason)), true);
  ok('…and it validates under verdict.js', Verdict.validate(vUnj).ok, true);

  /* ── 0 ACCEPTED NIGHTS IS NOT A PASS (batch 102 A2) ───────────────────────────────────────── */
  const vEmpty = verdictFor(
    classify(
      three('2026-06-15').filter((p2) => !/ECGDex/.test(p2)),
      { '2026-06-15': { nodes: ['OxyDex', 'PpgDex'] } }
    ),
    { commit: 'deadbeef', at: '2026-01-01T00:00:00Z' }
  );
  ok('a corpus with no eligible night reads UNKNOWN', vEmpty.status, 'UNKNOWN');
  ok('…and says the published population is empty', /population is empty/.test(String(vEmpty.reason)), true);
  ok('…and validates', Verdict.validate(vEmpty).ok, true);
  const vNone = verdictFor(classify([], {}), { commit: 'deadbeef', at: '2026-01-01T00:00:00Z' });
  ok('no tracked night at all reads UNKNOWN with its own reason', [vNone.status, /nothing to judge/.test(String(vNone.reason))], ['UNKNOWN', true]);

  const vOk = verdictFor(classify(three('2026-06-10'), S('2026-06-10')), { commit: 'deadbeef', at: '2026-01-01T00:00:00Z' });
  ok('a clean population is PASS with a null reason', [vOk.status, vOk.reason], ['PASS', null]);
  ok('the window count equals the window list length', vOk.result.window.count, vOk.result.window.nights.length);
  ok('checked + excluded = eligible', vOk.population.checked + vOk.population.excluded, vOk.population.eligible);
  ok('the verdict validates under verdict.js', Verdict.validate(vOk).ok, true);

  const vBad = verdictFor(
    classify(
      three('2026-06-13').filter((p) => !/ECGDex/.test(p)),
      S('2026-06-13')
    ),
    { commit: 'deadbeef', at: '2026-01-01T00:00:00Z' }
  );
  ok('a disagreement is FAIL', vBad.status, 'FAIL');
  ok('…and carries a reason naming the night', /2026-06-13/.test(String(vBad.reason)), true);
  ok('…and still validates (a FAIL is a verdict, not an error)', Verdict.validate(vBad).ok, true);

  ok('the volatile fields are dropped from the compared text', /"at": null/.test(stableText(vOk)), true);

  console.log(fails ? `\ntrio-eligible-nights --selftest: ${fails} FAILED of ${legs}` : `\ntrio-eligible-nights --selftest: all ${legs} selftests passed`);
  return fails === 0;
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(
      readFileSync(fileURLToPath(import.meta.url), 'utf8')
        .split('\n')
        .slice(7, 41)
        .join('\n')
    );
    return 0;
  }
  if (args.includes('--selftest')) return selftest() ? 0 : 1;

  /* The verdict judges the checkout of the run, so a run from another checkout refuses here. */
  ROOT = judgeRootOrDie(import.meta.url);

  const { c, v } = build();
  const abs = join(ROOT, OUT_REL);
  const summary =
    `${v.status} — ${v.result.corpus.count} of ${v.population.checked} tracked night folder(s) are trio-eligible; ` +
    `${v.result.window.count} inside ${WINDOW.from} → ${WINDOW.to}` +
    (v.population.excluded ? `; ${v.population.excluded} excluded` : '') +
    (v.result.droppedFiles.total ? `; ${v.result.droppedFiles.total} tracked file(s) dropped` : '') +
    (v.reason ? `\n  reason: ${v.reason}` : '');

  if (args.includes('--json')) {
    console.log(JSON.stringify(v, null, 2));
    return v.status === 'PASS' ? 0 : 1;
  }
  if (args.includes('--check')) {
    if (!existsSync(abs)) {
      console.error(`trio-eligible-nights --check: ${OUT_REL} is absent — run the tool with no flags and commit it`);
      return 1;
    }
    let have = null;
    try {
      have = JSON.parse(readFileSync(abs, 'utf8'));
    } catch (e) {
      console.error(`trio-eligible-nights --check: ${OUT_REL} does not parse — ${e.message}`);
      return 1;
    }
    if (stableText(have) !== stableText(v)) {
      console.error(`trio-eligible-nights --check: ${OUT_REL} is STALE against the tracked corpus — re-run the tool with no flags and commit it`);
      console.error(`  committed: ${JSON.stringify(have.result && have.result.window)}`);
      console.error(`  measured:  ${JSON.stringify(v.result.window)}`);
      return 1;
    }
    console.log(`✓ ${OUT_REL} is current against the tracked corpus — ${summary}`);
    return v.status === 'PASS' ? 0 : 1;
  }
  writeFileSync(join(writeRootOrDie(import.meta.url), OUT_REL), `${JSON.stringify(v, null, 2)}\n`, 'utf8');
  console.log(`wrote ${OUT_REL} — ${summary}`);
  if (c.misdated.length) console.log(`  misdated export(s): ${c.misdated.join(', ')}`);
  return v.status === 'PASS' ? 0 : 1;
}

/* THE CLI RUNS ONLY WHEN THIS FILE IS THE ENTRY POINT. `tests/run-tests.mjs` imports the classifier
   to hold the committed artifact against the tracked tree, and a CLI at module scope would exit the
   suite instead (row `2026-10-21-selftest-all-runs-its-cli-at-module-scope`). The one sanctioned
   spelling is `isCliEntry`, because comparing `process.argv[1]` with this module by hand answers
   wrongly through a symlink; a suite leg reds every other spelling. */
if (isCliEntry(import.meta.url)) process.exit(main());
