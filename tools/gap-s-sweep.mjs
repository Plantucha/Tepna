#!/usr/bin/env node
/*
 * tools/gap-s-sweep.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * WHERE DOES THE CVHR INDEX MOVE AS THE GAP CUT MOVES, ON BOTH NODES? — a MEASUREMENT, not a decision.
 *
 * ECG-SATURATION-ABSENCE §"GAP_S": the cut that turns an inter-beat interval into an ABSENCE (`spansGap`,
 * excluded, never median-filled) is `GAP_S = 10 s` in ecgdex-dsp.js and `PPG_CVHR_GAP_S = 10` in
 * ppgdex-dsp.js — two constants held equal by a comment, and the CVHR index on both nodes sums active
 * seconds under that cut. The owner ruled 2026-09-21: MEASURE BEFORE RULING. This tool sweeps the cut on
 * BOTH nodes together over the paired box nights and reports where the index moves; the owner rules on
 * the numbers. The report was pre-stated before the first run (scratchpad gaps/PRESTATED.md,
 * 2026-09-22T06:24Z, reproduced in the PR body); it carries NO bands.
 *
 * HOW THE CUT IS MOVED WITHOUT EDITING THE SHIPPED FILES. Each value gets its own co-loaded vm realm in
 * which the source text of the ONE declaration line is substituted (`const GAP_S = 10;` /
 * `const PPG_CVHR_GAP_S = 10;`). The substitution REFUSES unless the line matches exactly once — a
 * second declaration, or a renamed one, would otherwise sweep nothing and report a flat curve as a
 * finding (§4b). The value 10 is the shipped realm and is run the same way, so "moved vs shipped" is
 * measured in one instrument, not against a number read off a different run.
 *
 * LAZY (owner rule, ≤ 8 GB): one night at a time, both files read, analysed under every value, and
 * only SCALARS kept (index, active seconds, reason); the checkpoint is appended per night so a killed
 * run resumes. Full-night ECG + PPG through two detectors × 8 values is the cost; it is sized on the
 * first night and printed before the rest run.
 *
 *   node tools/gap-s-sweep.mjs --nights <list.txt: "<date> <ecg> <ppg>" per line, TAB-separated if a path has a space> [--values 3,5,7.5,10,15,20,30,60]
 *                              [--out <json>] [--limit N] [--resume] [--ppg-keep-hz <hz>] [--ppg-only]
 *   --restrict-overlap  cut BOTH streams to the intersection of their host-clock windows before scoring (the
 *                  within-night active-window overlap candidate); nights with < 2 h of overlap are excluded
 *   --ppg-keep-hz  ROW-KEEPING decimation of the PPG to a coarser grid (a row is kept iff its sensor timestamp
 *                  advanced ≥ 1/hz since the last kept row; nothing is resampled or invented)
 *   node tools/gap-s-sweep.mjs --selftest
 *
 * THE WRITE READING (§3 of `WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md`). The results go to the path that `--out`
 * names. The default is `.cache/gap-s-sweep.json` beside this tool, and Git ignores it. No run writes
 * a tracked file by default, so the tool takes no guard.
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { isCliEntry } from './argv-guard.mjs';
import { readRunsSidecar, validityLine } from './trio-fold-validity.mjs';
import { exitFor } from './verdict-exit.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const req = createRequire(import.meta.url);

/* §∅: the RUNS sidecar beside each stream carries the validity the stream itself cannot. An absent one
   is validity UNKNOWN for that stream, never a clean stream, so the tally travels beside the numbers.
   A sidecar's rows are SAMPLE INDICES into the text as written, so a rewritten text invalidates them:
   `--restrict-overlap` cuts both streams and `--ppg-keep-hz` drops rows, and under either the sidecar
   is WITHHELD from that leg's parse with the withholding named in the row (never silently dropped). */
const VALIDITY = {};
const runsOf = (streamPath, stream) => readRunsSidecar(streamPath, stream, { tally: VALIDITY }).runsText;

export const ECG_DECL = /^(\s*)const GAP_S = 10;/m;
export const PPG_DECL = /^(\s*)const PPG_CVHR_GAP_S = 10;/m;

/* Substitute the ONE declaration; refuse on zero or several matches. Pure. */
export function patchConstant(src, decl, value, name) {
  const all = src.match(new RegExp(decl.source, 'gm')) || [];
  if (all.length !== 1) throw new Error(`${name}: expected exactly one declaration line, found ${all.length} — refusing to sweep a constant that may not be the one the index reads`);
  return src.replace(decl, (m, ws) => `${ws}const ${name} = ${value};`);
}

/* The realm lists live in tools/realm-manifest.js; re-exported under these names for cvhr-fold-rescore.mjs. */
export const ECG_FILES = req('./realm-manifest.js').ECG_REALM;
export const PPG_FILES = req('./realm-manifest.js').PPG_REALM;

function sandbox() {
  const sb = {
    console,
    Math,
    Date,
    JSON,
    Number,
    String,
    Array,
    Object,
    Float32Array,
    Float64Array,
    Int16Array,
    Int32Array,
    Uint8Array,
    Uint32Array,
    Map,
    Set,
    Promise,
    TextEncoder,
    TextDecoder,
    isFinite,
    isNaN,
    parseFloat,
    parseInt,
    setTimeout,
    clearTimeout,
    performance,
    Error,
    TypeError,
    RangeError
  };
  sb.window = sb;
  sb.self = sb;
  sb.globalThis = sb;
  const ctx = vm.createContext(sb);
  ctx.__DEX_NAMESPACED__ = true;
  return ctx;
}
/* EXPORTED for `tools/cvhr-fold-rescore.mjs`, which needs the SHIPPED realm rather than a swept one:
   pass `patchFile = null` and no declaration is substituted, so the constants are the ones that ship.
   Exported rather than copied — a second vm sandbox with its own globals list is how two tools come to
   score in two slightly different realms and compare the results as if they were one measurement. */
export function realm(files, patchFile, decl, name, value) {
  const DexBuild = req(join(ROOT, 'tools', 'build-core.js'));
  const ctx = sandbox();
  for (const f of files) {
    let src = readFileSync(join(ROOT, f), 'utf8');
    if (f === patchFile) src = patchConstant(src, decl, value, name);
    vm.runInContext(DexBuild.classicify(src), ctx, { filename: f + '@' + value });
  }
  return ctx;
}

/* ROW-KEEPING decimation of a PPG text to a coarser grid: the source is binned into 1/hz-second bins by
   its own sensor timestamp [ns] and the FIRST original row entering each bin is kept — an achieved rate
   of ≈ hz with jittered spacing (the box's own stream is also not on an exact grid). "Advance ≥ 1/hz
   since the last kept row" was tried first and snaps to every 4th row (44 Hz) on the 176 → 55 ratio,
   which is why the rule is bin entry. No sample is invented (never a resample); the header is kept; a
   row whose timestamp does not parse is dropped. Pure. */
export function decimatePpgText(text, hz) {
  if (!(hz > 0)) return text;
  const lines = text.split('\n');
  const out = [lines[0]];
  let lastBin = null;
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i];
    if (!l) continue;
    const j = l.indexOf(';');
    const k = l.indexOf(';', j + 1);
    if (j < 0 || k < 0) continue;
    const t = Number(l.slice(j + 1, k));
    if (!Number.isFinite(t)) continue;
    const bin = Math.floor((t * hz) / 1e9);
    if (bin !== lastBin) {
      out.push(l);
      lastBin = bin;
    }
  }
  return out.join('\n') + '\n';
}

/* The host-clock window of a Polar Sensor Logger / capture-host text: [first, last] `Phone timestamp` (column 0,
   ISO local wall-clock, Clock Contract floating ms). Pure. */
export function hostWindowMs(text) {
  const parse = (l) => {
    const j = l.indexOf(';');
    if (j < 0) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/.exec(l.slice(0, j));
    if (!m) return null;
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], m[7] ? +m[7].padEnd(3, '0') : 0);
  };
  let first = null;
  let last = null;
  let i = text.indexOf('\n') + 1;
  while (i < text.length && first === null) {
    const e = text.indexOf('\n', i);
    first = parse(text.slice(i, e < 0 ? text.length : e));
    i = e < 0 ? text.length : e + 1;
  }
  let e = text.length;
  while (e > 0 && last === null) {
    const b = text.lastIndexOf('\n', e - 2);
    last = parse(text.slice(b + 1, e));
    e = b + 1;
    if (b < 0) break;
  }
  return first != null && last != null ? [first, last] : null;
}
/* Keep only rows whose host timestamp lies inside [lo, hi] ms. Pure; header kept. */
export function cutToWindow(text, lo, hi) {
  const lines = text.split('\n');
  const out = [lines[0]];
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i];
    if (!l) continue;
    const w = hostWindowMs(lines[0] + '\n' + l + '\n');
    if (w && w[0] >= lo && w[0] <= hi) out.push(l);
  }
  return out.join('\n') + '\n';
}
/* The overlap of the two streams' windows: hours both / hours either. Pure. */
export function overlapOf(wE, wP) {
  if (!wE || !wP) return null;
  const lo = Math.max(wE[0], wP[0]);
  const hi = Math.min(wE[1], wP[1]);
  const both = Math.max(0, hi - lo) / 3.6e6;
  const either = (Math.max(wE[1], wP[1]) - Math.min(wE[0], wP[0])) / 3.6e6;
  return { ecgHours: (wE[1] - wE[0]) / 3.6e6, ppgHours: (wP[1] - wP[0]) / 3.6e6, bothHours: both, eitherHours: either, fraction: either > 0 ? both / either : null, lo, hi };
}

/* One night under one value on both nodes → scalars only. opts.ppgKeepHz decimates the PPG text by rows;
   opts.ppgOnly skips the ECG (its index is then null WITH the reason). */
export function scoreNight(realms, ecgText, ppgText, opts) {
  opts = opts || {};
  let overlap = null;
  let ecgRuns = opts.ecgRunsText || null;
  let ppgRuns = opts.ppgRunsText || null;
  let ecgValidity = ecgRuns ? 'sidecar read' : 'sidecar absent — validity UNKNOWN';
  let ppgValidity = ppgRuns ? 'sidecar read' : 'sidecar absent — validity UNKNOWN';
  if (opts.restrictOverlap) {
    overlap = overlapOf(hostWindowMs(ecgText), hostWindowMs(ppgText));
    if (overlap && overlap.bothHours >= 2) {
      ecgText = cutToWindow(ecgText, overlap.lo, overlap.hi);
      ppgText = cutToWindow(ppgText, overlap.lo, overlap.hi);
      if (ecgRuns) ecgValidity = 'sidecar withheld — the text was cut to the overlap, so its sample indices no longer address it';
      if (ppgRuns) ppgValidity = 'sidecar withheld — the text was cut to the overlap, so its sample indices no longer address it';
      ecgRuns = null;
      ppgRuns = null;
    } else {
      const reason = overlap ? 'overlap < 2 h' : 'a host window did not parse, so the overlap is unread';
      return { ecg: { index: null, reason }, ppg: { index: null, reason }, overlap };
    }
  }
  if (opts.ppgKeepHz) {
    ppgText = decimatePpgText(ppgText, opts.ppgKeepHz);
    if (ppgRuns) ppgValidity = 'sidecar withheld — rows were dropped to the keep grid, so its sample indices no longer address the text';
    ppgRuns = null;
  }
  const E = realms.ecg;
  const P = realms.ppg;
  let ecg = { index: null, reason: 'threw' };
  let ppg = { index: null, reason: 'threw' };
  if (opts.ppgOnly) ecg = { index: null, reason: 'skipped (--ppg-only)' };
  else {
    try {
      const r = E.ECGDSP.analyze(ecgRuns ? E.ECGDSP.parseECG(ecgText, { runsText: ecgRuns }) : E.ECGDSP.parseECG(ecgText), null);
      ecg = {
        index: r.cvhr ? r.cvhr.index : null,
        denomSec: r.cvhr ? r.cvhr.denomSec : null,
        events: r.cvhr && r.cvhr.events ? r.cvhr.events.length : null,
        nBeats: r.nBeats != null ? r.nBeats : null,
        reason: r.cvhr && r.cvhr.suppressed ? 'suppressed' : null,
        validity: ecgValidity
      };
    } catch (e) {
      ecg = { index: null, reason: 'threw: ' + String(e && e.message).slice(0, 80) };
    }
  }
  try {
    const r = P.PPGDSP.analyze(ppgRuns ? P.PPGDSP.parsePPG(ppgText, { runsText: ppgRuns }) : P.PPGDSP.parsePPG(ppgText, undefined), null);
    ppg = {
      index: r.cvhrIndex != null ? r.cvhrIndex : null,
      events: r.cvhrEvents != null ? r.cvhrEvents : null,
      nBeats: r.nBeats != null ? r.nBeats : null,
      reason: r.cvhrReason || null,
      validity: ppgValidity,
      ...(opts.ppgKeepHz ? { keepHz: opts.ppgKeepHz, rows: ppgText.split('\n').filter((l) => l.trim()).length - 1 } : {})
    };
  } catch (e) {
    ppg = { index: null, reason: 'threw: ' + String(e && e.message).slice(0, 80) };
  }
  return overlap ? { ecg, ppg, overlap } : { ecg, ppg };
}

/** Nights that gave an index on either node at any value. A sweep with none measured nothing. */
export function measuredNights(rows) {
  return rows.filter((r) => Object.values(r.byValue || {}).some((s) => s && ((s.ecg && s.ecg.index != null) || (s.ppg && s.ppg.index != null)))).length;
}

/* The report over the checkpoint's rows, pure — the pre-stated three sections, no bands. */
export function report(rows, values, shipped) {
  const per = {};
  const med = (a) => {
    const s = a.filter((v) => v != null && Number.isFinite(v)).sort((x, y) => x - y);
    return s.length ? (s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null;
  };
  /* AVERAGE ranks for ties. The first version broke ties by input order, which put the decimation
     result at 0.4999 against a pre-stated 0.5 band while average ranks gave 0.508 — a tie rule must not
     be the thing that decides a band, so it is the textbook one now. */
  const rank = (a) => {
    const idx = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]);
    const r = new Array(a.length);
    let k = 0;
    while (k < idx.length) {
      let j = k;
      while (j + 1 < idx.length && idx[j + 1][0] === idx[k][0]) j++;
      const avg = (k + j) / 2;
      for (let m = k; m <= j; m++) r[idx[m][1]] = avg;
      k = j + 1;
    }
    return r;
  };
  const spearman = (a, b) => {
    const pairs = a.map((v, i) => [v, b[i]]).filter(([x, y]) => x != null && y != null && Number.isFinite(x) && Number.isFinite(y));
    if (pairs.length < 4) return null;
    const ra = rank(pairs.map((p) => p[0]));
    const rb = rank(pairs.map((p) => p[1]));
    const n = pairs.length;
    const ma = (n - 1) / 2;
    let sxy = 0;
    let sxx = 0;
    let syy = 0;
    for (let i = 0; i < n; i++) {
      sxy += (ra[i] - ma) * (rb[i] - ma);
      sxx += (ra[i] - ma) ** 2;
      syy += (rb[i] - ma) ** 2;
    }
    return sxx && syy ? sxy / Math.sqrt(sxx * syy) : null;
  };
  for (const v of values) {
    const at = (node) => rows.map((r) => (r.byValue[String(v)] ? r.byValue[String(v)][node] : null));
    const ship = (node) => rows.map((r) => (r.byValue[String(shipped)] ? r.byValue[String(shipped)][node] : null));
    const sec = {};
    for (const node of ['ecg', 'ppg']) {
      const cur = at(node);
      const base = ship(node);
      const idx = cur.map((x) => (x ? x.index : null));
      const bidx = base.map((x) => (x ? x.index : null));
      const both = idx.map((x, i) => [x, bidx[i]]).filter(([x, y]) => x != null && y != null);
      sec[node] = {
        nights: idx.filter((x) => x != null).length,
        refused: cur.filter((x) => x && x.index == null).length,
        medianIndex: med(idx),
        /* The three figures below divide by THIS count, not by `nights`: a night needs both cuts. */
        pairedNights: both.length,
        movedAbs1: both.length ? both.filter(([x, y]) => Math.abs(x - y) >= 1).length / both.length : null,
        movedRel10: both.length ? both.filter(([x, y]) => (y === 0 ? x !== 0 : Math.abs(x - y) / Math.abs(y) >= 0.1)).length / both.length : null,
        medianDeltaVsShipped: med(both.map(([x, y]) => x - y))
      };
    }
    const e = at('ecg').map((x) => (x ? x.index : null));
    const p = at('ppg').map((x) => (x ? x.index : null));
    const pairs = e.map((x, i) => [x, p[i]]).filter(([x, y]) => x != null && y != null);
    sec.cross = { nights: pairs.length, medianAbsDiff: med(pairs.map(([x, y]) => Math.abs(x - y))), spearman: spearman(e, p) };
    per[String(v)] = sec;
  }
  const knee = { below: null, above: null };
  for (const v of values.filter((x) => x < shipped).sort((a, b) => b - a)) {
    const s = per[String(v)];
    if ((s.ecg.movedRel10 != null && s.ecg.movedRel10 >= 0.25) || (s.ppg.movedRel10 != null && s.ppg.movedRel10 >= 0.25)) {
      knee.below = v;
      break;
    }
  }
  for (const v of values.filter((x) => x > shipped).sort((a, b) => a - b)) {
    const s = per[String(v)];
    if ((s.ecg.movedRel10 != null && s.ecg.movedRel10 >= 0.25) || (s.ppg.movedRel10 != null && s.ppg.movedRel10 >= 0.25)) {
      knee.above = v;
      break;
    }
  }
  return {
    nights: rows.length,
    values,
    shipped,
    perValue: per,
    knee,
    kneeNote: 'the nearest value on each side of the shipped cut at which ≥ 25 % of nights move by ≥ 10 % on either node — where sensitivity lives, not a recommendation'
  };
}

function selftest() {
  let fail = 0;
  let ran = 0; // incremented by the assertion helper itself — a count is computed, never typed
  const ok = (n, c, d) => {
    ran++;
    console.log((c ? '  ok   ' : '  FAIL ') + n + (!c && d != null ? '  — ' + d : ''));
    if (!c) fail++;
  };
  {
    const at = (e, p) => ({ ecg: { index: e }, ppg: { index: p } });
    /* Three nights at 5 s, two at the shipped cut: only those two can move. */
    const rows = [
      { night: 'a', byValue: { 5: at(2, null), 10: at(1, null) } },
      { night: 'b', byValue: { 5: at(1, null), 10: at(1, null) } },
      { night: 'c', byValue: { 5: at(1, null), 10: at(null, null) } },
      { night: 'd', byValue: { 5: at(null, null), 10: at(null, null) } }
    ];
    const s = report(rows, [5, 10], 10).perValue['5'].ecg;
    ok('report: the moved share carries its own denominator, 2 pairs of 3 nights', s.nights === 3 && s.pairedNights === 2 && s.movedRel10 === 0.5, JSON.stringify(s));
    ok('measuredNights: a night with no index at any value is not measured', measuredNights(rows) === 3, String(measuredNights(rows)));
    ok('measuredNights: a sweep of refused nights measured none', measuredNights([rows[3]]) === 0);
    ok('--limit: a word is refused, not read as the whole list', main(['--nights', 'no-such-list', '--limit', 'abc']) === 2);
  }
  ok('patchConstant: substitutes the one declaration', /const GAP_S = 7\.5;/.test(patchConstant('  const GAP_S = 10; // x\n', ECG_DECL, 7.5, 'GAP_S')));
  let threw = null;
  try {
    patchConstant('const GAP_S = 10;\nconst GAP_S = 10;\n', ECG_DECL, 5, 'GAP_S');
  } catch (e) {
    threw = e.message;
  }
  ok('patchConstant: refuses two declarations', /found 2/.test(threw), threw);
  threw = null;
  try {
    patchConstant('const GAPS = 10;\n', ECG_DECL, 5, 'GAP_S');
  } catch (e) {
    threw = e.message;
  }
  ok('patchConstant: refuses zero declarations (a renamed constant sweeps nothing)', /found 0/.test(threw), threw);
  ok(
    'the shipped files carry exactly one declaration each (the sweep would refuse otherwise)',
    (readFileSync(join(ROOT, 'ecgdex-dsp.js'), 'utf8').match(new RegExp(ECG_DECL.source, 'gm')) || []).length === 1 &&
      (readFileSync(join(ROOT, 'ppgdex-dsp.js'), 'utf8').match(new RegExp(PPG_DECL.source, 'gm')) || []).length === 1
  );
  const rows = [];
  for (let i = 0; i < 8; i++) {
    const byValue = {};
    for (const v of [5, 10, 20]) byValue[String(v)] = { ecg: { index: 10 + i + (v === 5 ? 3 : v === 20 ? -0.2 : 0) }, ppg: { index: 9 + i + (v === 5 ? 2 : 0) } };
    rows.push({ night: 'n' + i, byValue });
  }
  const R = report(rows, [5, 10, 20], 10);
  ok('report: the shipped value moves 0 % vs itself', R.perValue['10'].ecg.movedRel10 === 0 && R.perValue['10'].ecg.medianDeltaVsShipped === 0);
  ok(
    'report: a +3 shift on every night at 5 s is 100 % moved by ≥ 1 and by ≥ 10 %',
    R.perValue['5'].ecg.movedAbs1 === 1 && R.perValue['5'].ecg.movedRel10 === 1 && R.perValue['5'].ecg.medianDeltaVsShipped === 3
  );
  ok('report: a −0.2 shift at 20 s moves 0 % by ≥ 1 and 0 % by ≥ 10 %', R.perValue['20'].ecg.movedAbs1 === 0 && R.perValue['20'].ecg.movedRel10 === 0);
  ok('report: cross-node Spearman is 1 on monotone planted indices', Math.abs(R.perValue['10'].cross.spearman - 1) < 1e-12, String(R.perValue['10'].cross.spearman));
  {
    const tied = [
      { night: 'a', byValue: { 10: { ecg: { index: 1 }, ppg: { index: 2 } } } },
      { night: 'b', byValue: { 10: { ecg: { index: 1 }, ppg: { index: 3 } } } },
      { night: 'c', byValue: { 10: { ecg: { index: 2 }, ppg: { index: 1 } } } },
      { night: 'd', byValue: { 10: { ecg: { index: 3 }, ppg: { index: 4 } } } }
    ];
    // average ranks: ecg [1.5,1.5,3,4] ↔ ppg [2,3,1,4] → ρ = 1 − 6·Σd²/(n(n²−1)) with d = [−0.5,−1.5,2,0] → 1 − 6·6.5/60 = 0.35
    ok(
      'report: ties take AVERAGE ranks (planted: ρ 0.3162 = Pearson over the ranks; the 1 − 6Σd²/(n(n²−1)) shortcut is exact only without ties)',
      Math.abs(report(tied, [10], 10).perValue['10'].cross.spearman - 0.31622776601683794) < 1e-9,
      String(report(tied, [10], 10).perValue['10'].cross.spearman)
    );
  }
  ok('report: the knee below the shipped cut is 5 (the only value that moved), none above', R.knee.below === 5 && R.knee.above === null, JSON.stringify(R.knee));
  /* NULL CONTROL — the instrument must SEE the cut. A flat curve on the real corpus is only a finding if a
     planted gap moves the number: a synthetic ECG night with one 20 s gap is analysed in patched realms at
     10 s and 30 s — at 10 the gap is an absence (excluded from the CVHR denominator), at 30 it is inside
     the cut and counted — so the active seconds must differ by ~130 s, and NOT differ between 3 and 10
     (the gap is an absence under both). The 130 s is the gap's own 20 s PLUS the 110 s mirror window
     `briefs/CVHR-HOLE-EDGE-EXCLUSION-2026-10-19-BRIEF.md` added: the detector now excludes every second
     whose own decision window reaches the hole, so a hole costs its length plus that window. The bound
     stays narrow for the same reason the old one did — a 5400 s span quotient must still red it.
     Without this, a renamed constant or a dead code path would sweep
     nothing and report "GAP_S does not matter" as a result (§4b). */
  {
    const r10 = realm(ECG_FILES, 'ecgdex-dsp.js', ECG_DECL, 'GAP_S', 10);
    const r30 = realm(ECG_FILES, 'ecgdex-dsp.js', ECG_DECL, 'GAP_S', 30);
    const r3 = realm(ECG_FILES, 'ecgdex-dsp.js', ECG_DECL, 'GAP_S', 3);
    const mk = (ctx) => {
      const rec = ctx.ECGDSP.genSynthetic({ durSec: 1800, seed: 20260922 });
      const mid = Math.floor(rec.int16.length / 2);
      return ctx.ECGDSP.analyze(Object.assign({}, rec, { gaps: [{ idx: mid, ms: 20000 }] }), null);
    };
    const d10 = mk(r10).cvhr.denomSec;
    const d30 = mk(r30).cvhr.denomSec;
    const d3 = mk(r3).cvhr.denomSec;
    ok(
      'NULL CONTROL · a planted 20 s gap is counted at GAP_S 30 and excluded at 10: denominator differs by ~130 s (20 s gap + 110 s mirror window)',
      d30 - d10 > 120 && d30 - d10 < 140,
      JSON.stringify({ d10, d30, diff: +(d30 - d10).toFixed(2) })
    );
    ok('NULL CONTROL · …and is an absence under both 3 and 10 (no difference)', Math.abs(d10 - d3) < 1, JSON.stringify({ d3, d10 }));
  }
  {
    const hdr = 'Phone timestamp;sensor timestamp [ns];channel 0;channel 1;channel 2;ambient';
    const rows = [];
    for (let i = 0; i < 1760; i++) rows.push('x;' + Math.round((i * 1e9) / 176) + ';1;2;3;4'); // 10 s at 176 Hz
    const dec = decimatePpgText(hdr + '\n' + rows.join('\n') + '\n', 55);
    const kept = dec.split('\n').filter(Boolean).length - 1;
    ok('decimatePpgText: 10 s at 176 Hz keeps ≈ 550 rows at 55 Hz (bin entry, row-keeping, never a resample)', kept >= 545 && kept <= 555, String(kept));
    ok(
      'decimatePpgText: every kept row is an ORIGINAL row (no invented sample)',
      dec
        .split('\n')
        .filter(Boolean)
        .slice(1)
        .every((l) => rows.includes(l))
    );
    ok('decimatePpgText: the header survives and hz ≤ 0 is a no-op', dec.startsWith(hdr) && decimatePpgText('h\na;1;\n', 0) === 'h\na;1;\n');
  }
  {
    const hdr = 'Phone timestamp;sensor timestamp [ns];x';
    const mk = (h0, h1) => hdr + '\n' + ['2026-08-24T' + h0 + ':00:00.000;1;1', '2026-08-24T' + h1 + ':00:00.000;2;1'].join('\n') + '\n';
    const wE = hostWindowMs(mk('22', '23'));
    ok('hostWindowMs: first/last host timestamps parsed to floating ms', wE && wE[1] - wE[0] === 3.6e6, JSON.stringify(wE));
    const ov = overlapOf(hostWindowMs(mk('20', '23')), hostWindowMs(mk('22', '23')));
    ok(
      'overlapOf: 20–23 vs 22–23 → both 1 h, either 3 h, fraction 1/3',
      Math.abs(ov.bothHours - 1) < 1e-9 && Math.abs(ov.eitherHours - 3) < 1e-9 && Math.abs(ov.fraction - 1 / 3) < 1e-9,
      JSON.stringify(ov)
    );
    const cut = cutToWindow(hdr + '\n' + ['2026-08-24T20:30:00.000;1;1', '2026-08-24T22:30:00.000;2;1', '2026-08-24T23:30:00.000;3;1'].join('\n') + '\n', ov.lo, ov.hi);
    ok('cutToWindow: keeps only rows inside the intersection (1 of 3), header kept', cut.split('\n').filter(Boolean).length === 2 && cut.includes('22:30'), JSON.stringify(cut));
  }
  const R0 = report([{ night: 'x', byValue: { 10: { ecg: { index: null, reason: 'threw' }, ppg: { index: null } } } }], [10], 10);
  ok('report: refused nights count as refused and yield nulls, never zeros', R0.perValue['10'].ecg.refused === 1 && R0.perValue['10'].ecg.medianIndex === null);
  const pv = parseValues('3, 7.5,abc,0,');
  ok('parseValues: keeps the positive numbers and returns each refused entry', pv.values.join() === '3,7.5' && pv.bad.join('|') === 'abc|0|', JSON.stringify(pv));
  console.log(fail ? `${fail} failed of ${ran}` : `all ${ran} selftests passed`);
  return fail ? 1 : 0;
}

/** The `--values` list. A value that is not a positive number is returned in `bad`, never dropped:
 *  `--values abc` became an empty list, then the shipped 10 alone, and read as a sweep. */
export function parseValues(raw) {
  const parts = String(raw)
    .split(',')
    .map((x) => x.trim());
  const good = (x) => x !== '' && Number.isFinite(Number(x)) && Number(x) > 0;
  return { values: parts.filter(good).map(Number), bad: parts.filter((x) => !good(x)) };
}

function main(argv) {
  if (argv.includes('--selftest')) return selftest();
  const arg = (k, d) => {
    const i = argv.indexOf(k);
    return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d;
  };
  const list = arg('--nights', null);
  if (!list) {
    console.error('usage: node tools/gap-s-sweep.mjs --nights <list.txt> [--values 3,5,7.5,10,15,20,30,60] [--out <json>] [--limit N] [--resume] | --selftest');
    return 2;
  }
  const { values, bad } = parseValues(arg('--values', '3,5,7.5,10,15,20,30,60'));
  if (bad.length) {
    console.error(`--values takes positive numbers; it got ${bad.map((b) => JSON.stringify(b)).join(', ')}`);
    return 2;
  }
  const SHIPPED = 10;
  if (!values.includes(SHIPPED)) values.push(SHIPPED);
  values.sort((a, b) => a - b);
  const out = arg('--out', join(ROOT, '.cache', 'gap-s-sweep.json'));
  const limit = argv.includes('--limit') ? Number(argv[argv.indexOf('--limit') + 1]) : null;
  if (limit !== null && !(Number.isInteger(limit) && limit >= 1)) {
    console.error(`--limit takes a whole number of at least 1; it got ${JSON.stringify(argv[argv.indexOf('--limit') + 1] ?? null)}`);
    return 2;
  }
  const ppgKeepHz = Number(arg('--ppg-keep-hz', '0')) || 0;
  const ppgOnly = argv.includes('--ppg-only');
  const restrictOverlap = argv.includes('--restrict-overlap');
  const nights = readFileSync(list, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      /* TAB-separated when a path carries a space (`Ecg nightly`); whitespace-split otherwise. A path
         split on its own space read as ENOENT on the first phone night — the list format is stated. */
      const parts = l.includes('\t') ? l.split('\t') : l.split(/\s+/);
      const [night, ecg, ppg] = parts.map((x) => x.trim());
      return { night, ecg, ppg };
    })
    .slice(0, limit ?? undefined);
  if (!nights.length) {
    console.error(`no night in ${list} — nothing was swept and no result file was written`);
    return exitFor('NOT_RUN', { couldNotLook: true });
  }
  let rows = [];
  if (argv.includes('--resume') && existsSync(out)) rows = JSON.parse(readFileSync(out, 'utf8')).rows || [];
  const done = new Set(rows.map((r) => r.night));
  console.error(`▸ gap-s-sweep · ${nights.length} night(s) · values ${values.join(',')} · shipped ${SHIPPED} · resuming ${done.size}`);
  const t0 = Date.now();
  const realms = {};
  for (const v of values) realms[String(v)] = { ecg: realm(ECG_FILES, 'ecgdex-dsp.js', ECG_DECL, 'GAP_S', v), ppg: realm(PPG_FILES, 'ppgdex-dsp.js', PPG_DECL, 'PPG_CVHR_GAP_S', v) };
  console.error(`  realms built in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  for (const n of nights) {
    if (done.has(n.night)) continue;
    const tn = Date.now();
    const ecgText = ppgOnly ? '' : readFileSync(n.ecg, 'utf8');
    const ppgText = readFileSync(n.ppg, 'utf8');
    const ecgRunsText = ppgOnly ? null : runsOf(n.ecg, 'ECG');
    const ppgRunsText = runsOf(n.ppg, 'PPG');
    const byValue = {};
    for (const v of values) byValue[String(v)] = scoreNight(realms[String(v)], ecgText, ppgText, { ppgKeepHz, ppgOnly, restrictOverlap, ecgRunsText, ppgRunsText });
    rows.push({ night: n.night, ecg: n.ecg, ppg: n.ppg, byValue, ms: Date.now() - tn });
    writeFileSync(
      out,
      JSON.stringify({ generated: new Date().toISOString(), values, shipped: SHIPPED, ppgKeepHz: ppgKeepHz || null, ppgOnly, restrictOverlap, rows, report: report(rows, values, SHIPPED) }, null, 1)
    );
    console.error(
      `  ${n.night}  ${((Date.now() - tn) / 1000).toFixed(0)} s  ecg@10 ${byValue[String(SHIPPED)].ecg.index}  ppg@10 ${byValue[String(SHIPPED)].ppg.index}  (${rows.length}/${nights.length}, ${((Date.now() - t0) / 60000).toFixed(1)} min)`
    );
  }
  const validity = validityLine(VALIDITY);
  if (validity) console.error('  ' + validity);
  console.error('  results   ' + out);
  const m = measuredNights(rows);
  console.error(`  measured  ${m} of ${rows.length} night(s) gave an index on a node at one value or more`);
  if (!m) return exitFor('NOT_RUN', { couldNotLook: true });
  return 0;
}

if (isCliEntry(import.meta.url)) process.exit(main(process.argv.slice(2)));
