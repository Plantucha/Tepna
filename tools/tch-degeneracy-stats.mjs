#!/usr/bin/env node
/*
 * tools/tch-degeneracy-stats.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * HOW OFTEN DOES THE THREE-CORNERED HAT GO DEGENERATE, AND ON WHAT KIND OF NIGHT?
 * (TRIO-ARTIFACT-GATE-AND-N15-POWER §5's last Done-when item.)
 *
 * That item reads: *"several nights still yield negative variance (σ = null) or implausibly small σ
 * … That is the known quiet-order / correlated-error regime … a SEPARATE defect from artifact
 * contamination."* Three things in it are assertions rather than measurements — **how many** nights,
 * **which corner** lands on the boundary, and **whether** the correlated-error reading holds.
 *
 * THIS TOOL DOES NOT RE-ESTIMATE ANYTHING. `tools/tch-multinight.mjs --dir` already runs the shipped
 * `IntegratorTCH.threeCorneredHat` and already prints the excluded-night block with each night's σ
 * triple. This reads THAT output and does the arithmetic the brief's item asks for, so the primary
 * measurement stays the committed tool's own and this adds only counting + a permutation test.
 *
 * WHY A PERMUTATION TEST AND NOT A t-TEST: n = 8 degenerate nights. Nothing here is normal, nothing
 * here is well-powered, and the honest deliverable is as likely to be "not establishable at this n"
 * as a number — which is precisely what it turned out to be for the corner attribution.
 *
 * USAGE
 *   node tools/tch-multinight.mjs --dir uploads/trio > /tmp/tch.txt
 *   node tools/tch-degeneracy-stats.mjs /tmp/tch.txt
 *     --selftest   known-answer check on a synthetic fixture of that output (no corpus, no I/O)
 */
import { readFileSync, existsSync } from 'node:fs';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';

const argv = process.argv.slice(2);
/* `process.argv` BELONGS TO WHOEVER IS RUNNING: at module scope this refusal would read the
   IMPORTER's arguments, so it runs for the CLI only (residue
   `2026-10-20-four-argv-adopters-refuse-at-module-scope-and-export`). */
if (isCliEntry(import.meta.url)) refuseUnknownArgvOrExit(argv, { boolean: ['--selftest'], positional: true }, { tool: 'tch-degeneracy-stats' });
const SELFTEST = argv.includes('--selftest');

/* Column order in tch-multinight's magnitude table and its median lines: ECGDex / PpgDex / OxyDex. */
const CORNERS = ['ECGDex', 'PpgDex', 'OxyDex'];

/* THE PRODUCER WRITES TWO PLACEHOLDERS AND ONE FLAG, AND THE PARSER READS ALL THREE (Shrike 707 S1,
   F1). `tch-multinight.mjs` writes ` — ` for an absent σ (`f3`, `fmt`) and for an absent ρ, and it
   appends ` ⚠ρ-REJECTED` to the method column after an external-ρ refusal. A digits-only regex
   dropped every such line, so an absent value left the count as if it were zero. Here an absent
   value parses as null, and the line stays in the count. */
const SIG = '(?:[\\d.]+| — |—)';
const sigVal = (t) => (/^[\d.]+$/.test(t.trim()) ? +t.trim() : null);
const EXC_RE = new RegExp(`^\\s+(\\d{4}-\\d\\d-\\d\\d)\\s+σ\\s+(${SIG})\\/(${SIG})\\/(${SIG})(?:\\s|$)`, 'gm');
/* `\\s*` after the date, not `\\s+`: the producer pads the label to 7 characters, so a 10-character
   date runs into a 3-digit epoch count (`2026-07-18112`). The date has a fixed width, so the split
   is exact. */
const ROW_RE = new RegExp(`^\\s+(\\d{4}-\\d\\d-\\d\\d)\\s*(\\d+)\\s+([\\d.]+|—)\\s+\\S+(?: ⚠ρ-REJECTED)?\\s+(?:${SIG}\\/${SIG}\\/${SIG}|solve-failed)`, 'gm');

export function parseTch(txt) {
  const excluded = new Set();
  const sig = {};
  for (const m of txt.matchAll(EXC_RE)) {
    excluded.add(m[1]);
    sig[m[1]] = [sigVal(m[2]), sigVal(m[3]), sigVal(m[4])];
  }
  const rows = [];
  for (const m of txt.matchAll(ROW_RE)) rows.push({ night: m[1], epochs: +m[2], rho: m[3] === '—' ? null : +m[3], rejected: m[0].includes('⚠ρ-REJECTED') });
  return { rows, excluded, sig };
}

/* The boundary member is the smallest σ of the triple. With a σ absent, the absent corner may be the
   boundary one, so the member is undetermined and never guessed from the two that printed. */
export function boundaryMember(s) {
  if (!s || s.some((x) => x == null)) return null;
  return CORNERS[s.indexOf(Math.min(...s))];
}

/* THE PERCENTAGE IS OVER ONE POPULATION (Shrike 707 S2). The numerator counts the excluded nights
   that are also table rows, and the block nights outside the table are named apart. */
export function degeneracyShare(rows, excluded) {
  const tabled = new Set(rows.map((r) => r.night));
  const inTable = [...excluded].filter((n) => tabled.has(n));
  const notInTable = [...excluded].filter((n) => !tabled.has(n));
  return { inTable: inTable.length, tableRows: rows.length, share: rows.length ? inTable.length / rows.length : null, notInTable };
}

/* A median over no value prints `n/a`, never a crash (Shrike 707 F2). */
export const fmtMedian = (a) => {
  const m = median(a);
  return m == null ? 'n/a' : m.toFixed(2);
};

const median = (a) => {
  const s = a.slice().sort((x, y) => x - y);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null;
};

/* Deterministic LCG — no Math.random (house rule: a reported p-value must be reproducible). */
function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/* Two-sided Mann–Whitney by permutation. Two-sided ON PURPOSE: the direction was chosen after
   looking at the medians, so a one-sided p here would be the garden of forking paths. */
export function permTest(a, b, iters = 40000, seed = 1) {
  const U = (x, y) => {
    let u = 0;
    for (const p of x) for (const q of y) u += p > q ? 1 : p === q ? 0.5 : 0;
    return u;
  };
  const obs = U(a, b),
    all = a.concat(b),
    n1 = a.length,
    mid = (a.length * b.length) / 2;
  const rnd = lcg(seed);
  let hits = 0;
  for (let it = 0; it < iters; it++) {
    for (let i = all.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const t = all[i];
      all[i] = all[j];
      all[j] = t;
    }
    if (Math.abs(U(all.slice(0, n1), all.slice(n1)) - mid) >= Math.abs(obs - mid)) hits++;
  }
  return { U: obs, p: hits / iters };
}

/* Exact one-sided binomial tail, for "is one corner over-represented on the boundary?" */
export function binomTail(k, n, p) {
  const C = (a, b) => {
    let r = 1;
    for (let i = 0; i < b; i++) r = (r * (a - i)) / (i + 1);
    return r;
  };
  let s = 0;
  for (let i = k; i <= n; i++) s += C(n, i) * Math.pow(p, i) * Math.pow(1 - p, n - i);
  return s;
}

function report(txt) {
  const { rows, excluded, sig } = parseTch(txt);
  if (!rows.length) {
    console.error('no magnitude-table rows parsed — pipe `tch-multinight.mjs --dir <corpus>` output in');
    process.exit(2);
  }
  const tally = Object.fromEntries(CORNERS.map((c) => [c, 0]));
  const undetermined = [];
  for (const n of excluded) {
    const c = boundaryMember(sig[n]);
    if (c) tally[c]++;
    else undetermined.push(n);
  }
  const nDet = excluded.size - undetermined.length;
  const top = CORNERS.reduce((a, c) => (tally[c] > tally[a] ? c : a), CORNERS[0]);
  const pCorner = nDet ? binomTail(tally[top], nDet, 1 / 3) : null;
  /* An absent ρ cannot enter the rank test, so it is counted apart. */
  const rhoOf = (want) => rows.filter((r) => excluded.has(r.night) === want && r.rho != null).map((r) => r.rho);
  const rhoExc = rhoOf(true);
  const rhoInc = rhoOf(false);
  const noRho = rows.filter((r) => r.rho == null).length;
  const share = degeneracyShare(rows, excluded);

  console.log('TCH DEGENERACY — TRIO-ARTIFACT-GATE §5, last Done-when item\n');
  console.log('  nights in table              : ' + rows.length + (rows.some((r) => r.rejected) ? `  (${rows.filter((r) => r.rejected).length} with an external ρ rejected)` : ''));
  console.log('  DEGENERATE (negative classic) : ' + share.inTable + ' of ' + share.tableRows + '  (' + (share.share * 100).toFixed(0) + ' %)');
  if (share.notInTable.length) console.log(`  block nights with no table row : ${share.notInTable.length} (${share.notInTable.join(', ')}), not in the percentage`);
  console.log('\n  boundary member (the ~0 corner):');
  for (const c of CORNERS) console.log('    ' + c.padEnd(8) + ' ' + tally[c]);
  if (undetermined.length) console.log(`    undetermined ${undetermined.length} (a σ is absent: ${undetermined.join(', ')})`);
  console.log(
    pCorner == null
      ? '    → no night with a whole triple, so no corner test'
      : '    → P(X ≥ ' + tally[top] + ' | n=' + nDet + ', uniform 1/3) = ' + pCorner.toFixed(3) + (pCorner > 0.05 ? '   NOT establishable at this n' : '')
  );
  console.log('\n  co-motion ρ (the parameter the correlated fit uses to rescue these nights):');
  console.log('    degenerate  n=' + rhoExc.length + '  median ' + fmtMedian(rhoExc));
  console.log('    estimated   n=' + rhoInc.length + '  median ' + fmtMedian(rhoInc));
  if (noRho) console.log(`    no ρ        n=${noRho} (absent ρ, not in the test)`);
  if (!rhoExc.length || !rhoInc.length) {
    console.log('    → one group is empty, so the permutation test has nothing to compare');
    return;
  }
  const t = permTest(rhoExc, rhoInc);
  console.log('    → two-sided permutation p = ' + t.p.toFixed(3) + (t.p > 0.05 ? '   suggestive, not significant' : ''));
}

function selftest() {
  let fail = 0;
  const ok = (n, c, d) => {
    console.log((c ? '  ok   ' : '  FAIL ') + n + (d != null && !c ? '  — ' + d : ''));
    if (!c) fail++;
  };
  const fixture = [
    '  2026-01-01 80  0.50  classic→classic           1.00/2.00/3.00        1.00/2.00/3.00        PpgDex',
    '  2026-01-02 80  0.10  correlated→correlated     1.00/2.00/0.01        1.00/2.00/0.01        PpgDex',
    '    2 night(s) EXCLUDED — negative classic variance,',
    '      2026-01-02  σ 1.00/2.00/0.01  (method correlated)',
    '      2026-01-03  σ 0.02/2.00/3.00  (method correlated)'
  ].join('\n');
  const { rows, excluded, sig } = parseTch(fixture);
  ok('parses the magnitude table', rows.length === 2, 'rows=' + rows.length);
  ok('parses the excluded block', excluded.size === 2 && sig['2026-01-03'][0] === 0.02, JSON.stringify([...excluded]));
  ok('boundary member is the MINIMUM σ, not a fixed column', CORNERS[sig['2026-01-03'].indexOf(Math.min(...sig['2026-01-03']))] === 'ECGDex');
  // Known answers for the statistics, so a refactor cannot quietly change a published p-value.
  ok('binomTail(5,8,1/3) ≈ 0.088', Math.abs(binomTail(5, 8, 1 / 3) - 0.0879) < 0.001, binomTail(5, 8, 1 / 3).toFixed(4));
  ok('binomTail(8,8,1/3) ≈ 1/6561', Math.abs(binomTail(8, 8, 1 / 3) - 1 / 6561) < 1e-6);
  // A separated pair must come back small; an interleaved pair must not.
  const sep = permTest([1, 2, 3], [10, 11, 12, 13], 4000);
  const mix = permTest([1, 5, 9], [2, 6, 10, 14], 4000);
  ok('permTest separates a clearly-shifted pair', sep.p < 0.1, 'p=' + sep.p.toFixed(3));
  ok('…and does NOT flag an interleaved pair', mix.p > 0.3, 'p=' + mix.p.toFixed(3));
  /* Shrike 707 · the producer's own placeholders, written the way `tch-multinight.mjs` writes them. */
  const prod = [
    '  2026-02-01 80  0.50  classic→classic           1.00/2.00/3.00        1.00/2.00/3.00        PpgDex',
    '  2026-02-02 80  0.20  classic→correlated ⚠ρ-REJECTED  1.90/3.20/ —         1.90/3.20/ —         OxyDex',
    '  2026-02-05112  0.30  classic→classic           1.00/2.00/3.00        1.00/2.00/3.00        PpgDex',
    '  2026-02-03 80   —    classic→classic           1.00/2.00/3.00        solve-failed          ?',
    '    2 night(s) EXCLUDED — negative classic variance,',
    '      2026-02-02  σ 1.90/3.20/ —   (method correlated)',
    '      2026-02-04  σ 0.02/2.00/3.00  (method correlated)'
  ].join('\n');
  const P = parseTch(prod);
  ok(
    '707 F1 · a ⚠ρ-REJECTED row parses',
    P.rows.some((r) => r.night === '2026-02-02' && r.rejected),
    JSON.stringify(P.rows)
  );
  ok('707 S1 · an absent ρ and a failed solve still parse as a table row', P.rows.length === 4 && P.rows.find((r) => r.night === '2026-02-03').rho === null, 'rows=' + P.rows.length);
  ok('707 S1 · an absent σ in the block keeps the night degenerate', P.excluded.size === 2 && P.sig['2026-02-02'][2] === null, JSON.stringify([...P.excluded]));
  ok('707 S1 · its boundary member is undetermined, never guessed', boundaryMember(P.sig['2026-02-02']) === null && boundaryMember(P.sig['2026-02-04']) === 'ECGDex');
  const D = degeneracyShare(P.rows, P.excluded);
  ok('707 S2 · the percentage counts table nights only', D.inTable === 1 && D.tableRows === 4 && D.notInTable.join() === '2026-02-04', JSON.stringify(D));
  ok(
    '707 · a date fused to a 3-digit epoch count still parses',
    P.rows.some((r) => r.night === '2026-02-05' && r.epochs === 112),
    JSON.stringify(P.rows.map((r) => r.night))
  );
  ok('707 F2 · a median over no value prints n/a', fmtMedian([]) === 'n/a' && fmtMedian([0.5]) === '0.50');
  console.log(fail ? '\nselftest: ' + fail + ' FAILED' : '\nselftest: all green');
  return fail;
}

if (SELFTEST) process.exit(selftest());
const path = argv.find((a) => !a.startsWith('--'));
if (!path || !existsSync(path)) {
  console.error('usage: node tools/tch-multinight.mjs --dir uploads/trio > /tmp/tch.txt && node tools/tch-degeneracy-stats.mjs /tmp/tch.txt');
  process.exit(2);
}
report(readFileSync(path, 'utf8'));
