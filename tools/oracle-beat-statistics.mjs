#!/usr/bin/env node
/*
 * tools/oracle-beat-statistics.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * HOLDS THE FRAGMENTATION INDICES AND SAMPLE ENTROPY AGAINST THEIR PUBLISHED DEFINITIONS
 *
 * PulseDex, ECGDex and PpgDex each carry a copy of these statistics, and the known-answer tests pin
 * what the copies DO. This tool asks whether they do what the cited papers SAY. It reads the beat
 * annotations of a public WFDB record set, computes every figure a second time from the text of the
 * paper, and compares (PHYSIONET-SOFTWARE-ORACLES-2026-10-04-BRIEF.md, rows 3 and 4).
 *
 * ── THE SECOND READING ──────────────────────────────────────────────────────────────────────────
 * Costa, Davis & Goldberger 2017 (Front Physiol 8:255, doi:10.3389/fphys.2017.00255):
 *   · a beat is an inflection point when the increment changes its sign, or changes to or from zero;
 *   · an acceleration or deceleration segment holds increments that are all below or all above zero;
 *   · PIP is the percentage of inflection points, IALS is 1 / the mean segment length, and PSS is the
 *     complement of the percentage of intervals in segments of three or more.
 * Richman & Moorman 2000 (Am J Physiol 278:H2039, doi:10.1152/ajpheart.2000.278.6.H2039): sample
 * entropy is −ln(A/B) over the N − m templates, with no self-match.
 * The reference works on whole sample ticks, so it has no rounding, and it shares no line with a node.
 * It is a reading of the two texts. It is NOT the authors' program, and a run says nothing about that.
 *
 * ── WHAT IT DOES NOT DECIDE ─────────────────────────────────────────────────────────────────────
 *   · PAS. The text admits two counts of an alternation segment, with or without the interval that
 *     opens the next segment. The run prints both and judges neither.
 *   · Two level increments in a row. The formula of the paper (a product of zero or less) counts the
 *     beat between them, and its sentence (a change to or from zero) does not. The reference follows
 *     the sentence, and the run prints how many beats turn on it.
 *   · The 20 000-beat cap on sample entropy. No caller in the suite reaches it. The run prints how far
 *     a thinned night moves from the full night.
 *
 *   node tools/oracle-beat-statistics.mjs --dir <nsrdb> [--ann atr] [--json]
 *   node tools/oracle-beat-statistics.mjs --dir <nsrdb> --modules <another checkout>
 *   node tools/oracle-beat-statistics.mjs --selftest | --verdict-sample
 *
 * The rule, stated before the run: on EVERY record each figure equals the reference to the last digit
 * the node prints. Three records are the least it judges, and the floor holds for each figure.
 */
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { BEAT_CODES, parseHea, readAtr } from './ecg-physionet-differential.mjs';
import { makeVerdict, printVerdict } from './verdict-emit.mjs';

const TOOL = 'tools/oracle-beat-statistics.mjs';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DexBuild = createRequire(import.meta.url)('./build-core.js');

const NORMAL = 1; // WFDB annotation code N
const RR_MS = [300, 2000]; // an interval outside this range is a fault of the annotation, not a beat pair
const MIN_STRETCH = 4; // the nodes give no fragmentation below four beats
const WINDOW = 3000; // beats of one sample-entropy comparison, far under the 20 000-beat cap
const CAP = 20000;
const MIN_RECORDS = 3;
/* Each figure that a full run compares. A figure that fewer than MIN_RECORDS records gave is not examined,
   so the run does not decide. A record with no stretch of 100 normal beats gives no sample entropy. */
const FIGURES = [...['PulseDex', 'ECGDex'].flatMap((n) => ['pip', 'ials', 'pss', 'sampEn'].map((k) => `${n} ${k}`)), 'PpgDex sampEn'];

/* ── the reference ───────────────────────────────────────────────────────────────────────────── */

/** Every index over a list of unbroken stretches of whole-number intervals. */
export function referenceFragmentation(stretches) {
  let beats = 0,
    increments = 0,
    inflections = 0,
    levelPairs = 0,
    segments = 0,
    inSegments = 0,
    inLong = 0,
    altInner = 0,
    altOuter = 0;
  for (const x of stretches) {
    if (x.length < MIN_STRETCH) continue;
    const up = [];
    for (let i = 1; i < x.length; i++) up.push(x[i] > x[i - 1] ? 'A' : x[i] < x[i - 1] ? 'B' : '0');
    beats += x.length;
    increments += up.length;
    for (let i = 1; i < up.length; i++) {
      if (up[i] !== up[i - 1]) inflections++;
      else if (up[i] === '0') levelPairs++;
    }
    // A segment is a maximal block of one letter. The text split keeps this reading apart from a run counter.
    const word = up.join('');
    for (const block of word.match(/A+|B+/g) || []) {
      segments++;
      inSegments += block.length;
      if (block.length >= 3) inLong += block.length;
    }
    for (const alt of word.match(/(?:AB)+A?|(?:BA)+B?/g) || []) if (alt.length >= 4) altOuter += alt.length;
    const single = word.replace(/A{2,}|B{2,}|0+/g, (s) => '.'.repeat(s.length));
    for (const alt of single.match(/[AB]+/g) || []) if (alt.length >= 4) altInner += alt.length;
  }
  if (!beats) return null;
  return {
    beats,
    pip: (100 * inflections) / beats,
    ials: segments ? segments / inSegments : null,
    pss: segments ? 100 * (1 - inLong / increments) : null,
    pasInner: segments ? (100 * altInner) / increments : null,
    pasOuter: segments ? (100 * altOuter) / increments : null,
    levelShare: (100 * levelPairs) / beats
  };
}

/** −ln(A/B) at m = 2 over whole-number intervals. Pairs come from a sorted list, not from a double loop. */
export function referenceSampEn(x, r) {
  const n = x.length - 2;
  if (n < 2) return null;
  const order = Array.from({ length: n }, (_, i) => i).sort((p, q) => x[p] - x[q]);
  let A = 0,
    B = 0;
  for (let p = 0; p < n; p++) {
    const i = order[p];
    for (let q = p + 1; q < n; q++) {
      const j = order[q];
      if (x[j] - x[i] > r) break;
      if (Math.abs(x[i + 1] - x[j + 1]) > r) continue;
      B++;
      if (Math.abs(x[i + 2] - x[j + 2]) <= r) A++;
    }
  }
  return A && B ? Math.log(B / A) : null;
}

const sd = (x) => {
  const m = x.reduce((p, c) => p + c, 0) / x.length;
  return Math.sqrt(x.reduce((p, c) => p + (c - m) ** 2, 0) / (x.length - 1));
};

/* ── the nodes ───────────────────────────────────────────────────────────────────────────────── */

export function loadNodes(root = ROOT) {
  const box = { console, setTimeout, clearTimeout, __DEX_NAMESPACED__: true };
  box.window = box;
  box.self = box;
  box.globalThis = box;
  const ctx = vm.createContext(box);
  for (const f of ['clock.js', 'kernel-constants.js', 'clock-seam.js', 'pulsedex-dsp.js', 'ecgdex-dsp.js', 'ppgdex-dsp.js'])
    vm.runInContext(DexBuild.classicify(readFileSync(join(root, f), 'utf8')), ctx, { filename: f });
  const P = ctx.PulseDex._bare,
    E = ctx.ECGDSP,
    G = ctx.PPGDSP;
  return {
    /* PulseDex marks the first beat after a cut. ECGDex marks an interval that is no beat pair, so the cut
       is an entry of its own. */
    pulseFrag: (ms) => {
      const all = ms.flat(),
        cut = new Uint8Array(all.length);
      let at = 0;
      for (const s of ms) {
        if (at) cut[at] = 1;
        at += s.length;
      }
      return P.fragmentation(all, cut);
    },
    ecgFrag: (ms) => {
      const all = [],
        gap = [];
      for (const s of ms) {
        if (all.length) {
          all.push(60000);
          gap.push(1);
        }
        for (const v of s) {
          all.push(v);
          gap.push(0);
        }
      }
      return E.fragmentation(all, gap);
    },
    pulseEnt: (x, r) => P.sampEn(x, 2, r),
    ecgEnt: (x, r) => E.sampEn(x, 2, r),
    ppgEnt: (x) => G.sampEn(x, 2, 0.2)
  };
}

/* ── one record ──────────────────────────────────────────────────────────────────────────────── */

/** Unbroken stretches of normal beats, in whole sample ticks. */
export function normalStretches(anns, fs) {
  const beats = anns.filter((a) => BEAT_CODES.has(a.code)),
    out = [];
  let cur = [];
  for (let i = 1; i < beats.length; i++) {
    const ticks = beats[i].sample - beats[i - 1].sample,
      ms = (1000 * ticks) / fs;
    if (beats[i].code === NORMAL && beats[i - 1].code === NORMAL && ms > RR_MS[0] && ms < RR_MS[1]) cur.push(ticks);
    else {
      if (cur.length >= MIN_STRETCH) out.push(cur);
      cur = [];
    }
  }
  if (cur.length >= MIN_STRETCH) out.push(cur);
  return out;
}

/** The nodes print one, two or three decimals. Two figures agree when they round to the same print. */
const same = (node, ref, digits) => (node === null || ref === null ? node === ref : Math.abs(node - ref) <= 0.5 * 10 ** -digits + 1e-9);

export function compareRecord(name, stretches, fs, nodes) {
  const ms = stretches.map((s) => s.map((t) => (1000 * t) / fs)),
    ref = referenceFragmentation(stretches);
  if (!ref) return null;
  const pulse = nodes.pulseFrag(ms),
    ecg = nodes.ecgFrag(ms),
    rows = [];
  for (const [node, got] of [
    ['PulseDex', pulse],
    ['ECGDex', ecg]
  ])
    for (const [key, digits] of [
      ['pip', 1],
      ['ials', 3],
      ['pss', 1]
    ])
      rows.push({ node, key, got: got && got[key], ref: ref[key], ok: !!got && same(got[key], ref[key], digits) });
  const longest = stretches.reduce((m, s) => (s.length > m.length ? s : m), []);
  let cap = null;
  if (longest.length >= 100) {
    const x = longest.slice(0, WINDOW),
      r = 0.2 * sd(x),
      e = referenceSampEn(x, r),
      xms = x.map((t) => (1000 * t) / fs),
      rms = (1000 * r) / fs;
    for (const [node, got, digits] of [
      ['PulseDex', nodes.pulseEnt(xms, rms), 3],
      ['ECGDex', nodes.ecgEnt(xms, rms), 3],
      ['PpgDex', nodes.ppgEnt(xms), 2]
    ])
      rows.push({ node, key: 'sampEn', got, ref: e, ok: same(got, e, digits) });
    if (longest.length > CAP) {
      const R = 0.2 * sd(longest);
      cap = {
        full: referenceSampEn(longest, R),
        thinned: nodes.pulseEnt(
          longest.map((t) => (1000 * t) / fs),
          (1000 * R) / fs
        )
      };
    }
  }
  return { name, ref, rows, cap };
}

const median = (v) => {
  const s = v.filter((x) => x !== null).sort((a, b) => a - b);
  return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : null;
};
const round = (x, d) => (x === null ? null : +x.toFixed(d));

export function judge(records, { eligible = records.length, refused = [], evidence = [TOOL], at = undefined } = {}) {
  const bad = records.filter((r) => r.rows.some((x) => !x.ok)),
    figures = Object.fromEntries(FIGURES.map((k) => [k, { records: 0, compared: 0, different: 0, medianDifference: [] }]));
  for (const r of records)
    for (const x of r.rows) {
      const k = `${x.node} ${x.key}`;
      figures[k].records++;
      if (!x.ok) figures[k].different++;
      if (x.got !== null && x.ref !== null) {
        figures[k].compared++;
        figures[k].medianDifference.push(x.got - x.ref);
      }
    }
  for (const f of Object.values(figures)) f.medianDifference = round(median(f.medianDifference), 3);
  const thin = Object.entries(figures)
    .filter(([, f]) => f.compared < MIN_RECORDS)
    .map(([k, f]) => `${k} on ${f.compared}`);
  const status = !records.length ? 'NOT_RUN' : bad.length ? 'FAIL' : thin.length ? 'UNDERPOWERED' : refused.length ? 'UNKNOWN' : 'PASS';
  const unread = refused.length ? `; ${refused.length} record(s) refused: ${refused.map((x) => `${x.record} (${x.why})`).join(', ')}` : '';
  const wrong = Object.entries(figures)
    .filter(([, f]) => f.different)
    .map(([k, f]) => `${k} on ${f.different}`);
  const caps = records.filter((r) => r.cap && r.cap.full !== null && r.cap.thinned !== null).map((r) => r.cap.thinned - r.cap.full);
  const mid = (k, d) => round(median(records.map((r) => r.ref[k])), d);
  return makeVerdict({
    gate: 'oracle-beat-statistics',
    status,
    population: { checked: records.length, eligible, excluded: eligible - records.length },
    criterion: { name: 'records_with_a_figure_that_differs_from_the_published_definition', threshold: 0, unit: 'records', direction: 'lte' },
    result: !records.length
      ? null
      : {
          recordsThatDiffer: bad.length,
          figures,
          reference: { pip: mid('pip', 1), ials: mid('ials', 3), pss: mid('pss', 1), pasInner: mid('pasInner', 2), pasOuter: mid('pasOuter', 2), levelShare: mid('levelShare', 2) },
          cap: { records: caps.length, medianDifference: round(median(caps), 3), smallest: caps.length ? round(Math.min(...caps), 3) : null, largest: caps.length ? round(Math.max(...caps), 3) : null }
        },
    reason: {
      NOT_RUN: 'no record gave an unbroken stretch of normal beats' + unread,
      FAIL: `${bad.length} of ${records.length} record(s) differ: ${wrong.join(', ')}${unread}`,
      UNDERPOWERED: `${records.length} record(s) read, and ${MIN_RECORDS} are the least this tool judges for each figure: ${thin.join(', ')}${unread}`,
      UNKNOWN: 'each record that was read agrees' + unread,
      PASS: null
    }[status],
    evidence,
    tool: TOOL,
    ...(at ? { at } : {})
  });
}

export function readRecords(dir, ann, nodes) {
  const names = readdirSync(dir)
    .filter((f) => f.endsWith('.' + ann) && existsSync(join(dir, f.slice(0, -ann.length) + 'hea')))
    .map((f) => f.slice(0, -ann.length - 1))
    .sort();
  const records = [],
    refused = [];
  for (const n of names) {
    /* One header that the parser cannot read refuses its own record by name. The other records still count,
       and `judge` then gives no PASS, because a named record is unread. */
    let h;
    try {
      h = parseHea(readFileSync(join(dir, n + '.hea'), 'utf8'));
    } catch (e) {
      refused.push({ record: n, why: e.message });
      continue;
    }
    const r = compareRecord(n, normalStretches(readAtr(readFileSync(join(dir, n + '.' + ann))), h.fs), h.fs, nodes);
    if (r) records.push(r);
  }
  return { names, records, refused };
}

/* ── the selftest ────────────────────────────────────────────────────────────────────────────── */

/** A heart with breathing, noise and the level steps that a coarse clock makes. Seeded. */
export function plantedStretch(seed, n, coarse = 1) {
  let s = seed >>> 0;
  const u = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s + 0.5) / 2 ** 32;
  };
  return Array.from({ length: n }, (_, i) => coarse * Math.round((110 + 9 * Math.sin(i / 2.7) + 8 * (u() + u() - 1)) / coarse));
}

/** What the two nodes did before this tool: a level step took the sign of the step before it. */
export function carriedSigns(stretches) {
  let beats = 0,
    ip = 0,
    runs = 0,
    steps = 0,
    short = 0;
  for (const x of stretches) {
    const g = [];
    for (let i = 1; i < x.length; i++) g.push(Math.sign(x[i] - x[i - 1]) || (g.length ? g[g.length - 1] : 1));
    beats += x.length;
    steps += g.length;
    let len = 1;
    for (let i = 1; i <= g.length; i++) {
      if (i < g.length && g[i] === g[i - 1]) len++;
      else {
        if (i < g.length) ip++;
        runs++;
        if (len < 3) short += len;
        len = 1;
      }
    }
  }
  return { pip: +((100 * ip) / beats).toFixed(1), ials: +(runs / beats).toFixed(3), pss: +((100 * short) / steps).toFixed(1) };
}

const sampleRecords = (nodes) => [11, 12, 13].map((seed) => compareRecord('planted-' + seed, [plantedStretch(seed, 900, 2), plantedStretch(seed + 50, 40, 2)], 128, nodes));

function selftest() {
  let ran = 0;
  const bad = [];
  const ok = (name, pass, detail) => {
    ran++;
    if (!pass) bad.push(name + (detail === undefined ? '' : ` — ${JSON.stringify(detail)}`));
  };
  const near = (a, b) => a !== null && Math.abs(a - b) < 1e-9;
  // The reference on series whose answer is known by hand.
  let f = referenceFragmentation([[10, 11, 11, 12, 11, 10, 9]]); // A 0 A B B B
  ok('a level step gives two inflection points', near(f.pip, 300 / 7), f);
  ok('a level step belongs to no segment', near(f.ials, 3 / 5), f);
  ok('the complement holds the level step', near(f.pss, 50), f);
  f = referenceFragmentation([[10, 11, 10, 11, 10, 11, 10]]);
  ok('an alternating series has segments of length one', f.ials === 1 && f.pss === 100 && near(f.pip, 500 / 7), f);
  ok('both readings of an alternation agree when nothing else follows', f.pasInner === 100 && f.pasOuter === 100, f);
  f = referenceFragmentation([[10, 11, 10, 11, 10, 11, 12]]); // A B A B AA
  ok('the two readings part when the alternation ends in a longer segment', near(f.pasInner, 400 / 6) && near(f.pasOuter, 500 / 6), f);
  f = referenceFragmentation([[10, 10, 10, 10]]);
  ok('a level series has no inflection and no segment', f.pip === 0 && f.ials === null && f.pss === null && f.levelShare === 50, f);
  f = referenceFragmentation([
    [10, 11, 12, 13],
    [20, 19, 18, 17]
  ]);
  ok('a cut between two stretches is no inflection', f.pip === 0 && near(f.ials, 1 / 3) && f.pss === 0, f);
  ok('a stretch under four beats leaves the count', referenceFragmentation([[10, 11, 10]]) === null);
  // Code 31 (`!`, a ventricular flutter wave) is a beat of the shared list. With no such beat, the two normal
  // beats on its sides read as one interval of 800 ms, and the two stretches join over the flutter.
  const flutter = normalStretches(
    [1, 1, 1, 1, 1, 31, 1, 1, 1, 1, 1].map((code, i) => ({ code, sample: 100 * i })),
    250
  );
  ok('a flutter wave cuts the stretch of normal beats', JSON.stringify(flutter) === '[[100,100,100,100],[100,100,100,100]]', flutter);
  const rhythm = normalStretches(
    [1, 1, 1, 28, 1, 1].map((code, i) => ({ code, sample: 100 * i })),
    250
  );
  ok('a change of rhythm is no beat, so it cuts nothing', JSON.stringify(rhythm) === '[[100,100,200,100]]', rhythm);
  // x = 1 2 1 2 1 2 at r = 0: templates (1,2)(2,1)(1,2)(2,1); B = 2, A = 2.
  ok('a periodic series has zero entropy', referenceSampEn([1, 2, 1, 2, 1, 2], 0) === 0);
  // x = 1 2 1 2 3 at r = 0: templates (1,2,1)(2,1,2)(1,2,3); B = 1, A = 0.
  ok('no longer match means no figure', referenceSampEn([1, 2, 1, 2, 3], 0) === null);
  // x = 1 2 3 1 2 3 1 2 4: (1,2) three times, (2,3) twice and (3,1) twice give B = 5. One pair each of
  // 123, 231 and 312 goes on to match, so A = 3.
  ok('a hand count of five pairs and three', near(referenceSampEn([1, 2, 3, 1, 2, 3, 1, 2, 4], 0), Math.log(5 / 3)), referenceSampEn([1, 2, 3, 1, 2, 3, 1, 2, 4], 0));
  // The annotation reader.
  const N = (sample, code = 1) => ({ sample, code });
  ok(
    'an ectopic beat ends a stretch, and a mark that is no beat does not',
    JSON.stringify(normalStretches([N(0), N(100), N(150, 28), N(200), N(300), N(400), N(450, 5), N(600), N(700), N(800)], 100)) === JSON.stringify([[100, 100, 100, 100]])
  );
  ok('an interval of three seconds ends a stretch', JSON.stringify(normalStretches([N(0), N(80), N(160), N(240), N(320), N(700), N(780)], 100)) === JSON.stringify([[80, 80, 80, 80]]));
  // The nodes, and the fault that this tool found.
  const nodes = loadNodes(),
    sample = sampleRecords(nodes);
  ok(
    'every figure of the three nodes follows the definition',
    sample.every((r) => r.rows.length === 9 && r.rows.every((x) => x.ok)),
    sample.map((r) => r.rows.filter((x) => !x.ok))
  );
  ok('three planted records pass', judge(sample).status === 'PASS');
  ok('two are too few to judge', judge(sample.slice(0, 2)).status === 'UNDERPOWERED');
  ok('none is no run', judge([]).status === 'NOT_RUN');
  const short = judge([1, 2, 3].map((i) => compareRecord('short' + i, [plantedStretch(i, 90), plantedStretch(i + 9, 80)], 128, nodes)));
  ok(
    'three records with no stretch of 100 beats do not decide, and the reason names the figure',
    short.status === 'UNDERPOWERED' && /PulseDex sampEn on 0, ECGDex sampEn on 0, PpgDex sampEn on 0/.test(short.reason) && !/pip/.test(short.reason),
    short
  );
  const old = { ...nodes, pulseFrag: (ms) => ({ ...carriedSigns(ms), pas: 0 }) },
    caught = judge(sampleRecords(old));
  ok('a carried sign fails, and the reason names the node', caught.status === 'FAIL' && /PulseDex pip on 3/.test(caught.reason) && !/ECGDex/.test(caught.reason), caught.reason);
  const thin = { ...nodes, ecgEnt: (x, r) => nodes.ecgEnt(x, r * 2) };
  ok('a wider tolerance fails', /ECGDex sampEn on 3/.test(judge(sampleRecords(thin)).reason || ''));
  const silent = { ...nodes, ecgFrag: () => null };
  ok('a node that gives nothing fails', judge(sampleRecords(silent)).status === 'FAIL');
  // The cap: a long planted night, thinned.
  const long = compareRecord('long', [plantedStretch(5, CAP + 500)], 128, nodes);
  ok('a night above the cap prints the thinned and the full figure', long.cap !== null && long.cap.full !== null && Math.abs(long.cap.thinned - long.cap.full) > 0.001, long.cap);
  ok('a night under the cap prints neither', sample[0].cap === null);
  if (bad.length) {
    for (const b of bad) console.error('  ✗ ' + b);
    console.error(`oracle-beat-statistics selftest: ${bad.length} of ${ran} FAILED`);
    return 1;
  }
  console.log(`oracle-beat-statistics selftest: ${ran} assertions passed`);
  return 0;
}

function main(argv) {
  refuseUnknownArgvOrExit(argv, { boolean: ['--selftest', '--verdict-sample', '--json'], valued: ['--dir', '--ann', '--modules'] }, { tool: TOOL });
  if (argv.includes('--selftest')) return selftest();
  if (argv.includes('--verdict-sample')) {
    console.log(JSON.stringify(judge(sampleRecords(loadNodes()), { evidence: [TOOL, 'three planted records'] })));
    return 0;
  }
  const opt = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d),
    dir = opt('--dir', null);
  if (!dir || !existsSync(dir)) {
    console.error('oracle-beat-statistics: give --dir <a directory of WFDB records with beat annotations>');
    return 2;
  }
  const { names, records, refused } = readRecords(dir, opt('--ann', 'atr'), loadNodes(opt('--modules', ROOT))),
    verdict = judge(records, { eligible: names.length, refused, evidence: [TOOL, ...records.map((r) => 'record ' + r.name)] });
  if (argv.includes('--json')) console.log(JSON.stringify(verdict));
  else {
    const r = verdict.result;
    if (r) {
      for (const [k, v] of Object.entries(r.figures)) console.log(`${k.padEnd(18)} differs on ${v.different} of ${v.records} record(s), median difference ${v.medianDifference}`);
      console.log(`by the definition, medians: PIP ${r.reference.pip} %, IALS ${r.reference.ials}, PSS ${r.reference.pss} %`);
      console.log(`PAS, not judged: ${r.reference.pasInner} % without the interval that opens the next segment, ${r.reference.pasOuter} % with it`);
      console.log(`beats between two level increments: ${r.reference.levelShare} %`);
      console.log(`sample entropy over a night above ${CAP} beats, thinned minus full: median ${r.cap.medianDifference} (${r.cap.smallest} to ${r.cap.largest}) in ${r.cap.records} record(s)`);
    }
    printVerdict(verdict);
  }
  return verdict.status === 'PASS' ? 0 : 1;
}

if (isCliEntry(import.meta.url)) process.exitCode = main(process.argv.slice(2));
