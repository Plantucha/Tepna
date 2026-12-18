#!/usr/bin/env node
/**
 * tools/af-screen-rhythm-study.mjs — study 3 of briefs/DEX-EVIDENCE-STUDIES-2026-12-17-BRIEF.md
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * DOES THE AF SCREEN OF ECGDex FLAG ATRIAL FIBRILLATION, AND ONLY THAT?
 *
 * The code under test is `ECGMorph.afScreen` in `ecgdex-morph.js`, and the path that feeds it from
 * raw ECG. The reference is the rhythm annotation of three open ECG sets. The pre-statement
 * `pre-statements/2026-12-17-af-screen-rhythm-study.md` fixes the data, the two arms, the
 * statistics and the gates. This tool applies that text and nothing else.
 *
 *   node tools/af-screen-rhythm-study.mjs --selftest
 *   node tools/af-screen-rhythm-study.mjs --verdict-sample
 *   node tools/af-screen-rhythm-study.mjs --afdb DIR --mitdb DIR --nsrdb DIR [--json] [--records]
 *   node tools/af-screen-rhythm-study.mjs --afdb DIR --mitdb DIR --nsrdb DIR --smoke N
 *
 * THE TWO ARMS
 *   Arm R: the screen reads intervals from the reference beat annotation. Every beat has quality 1.
 *          R1 gives every beat the type 'N'. R2 (two sets) takes the type from the annotation.
 *          This arm tests the rule alone.
 *   Arm P: the shipped detector, quality gate and beat classifier read the raw ECG, then the screen
 *          runs. This arm tests what the page shows.
 *
 * WHAT THIS TOOL MUST NOT DO
 *   1 · IT MUST NOT COPY THE RULE. Each 32-beat window goes to the shipped `afScreen` twice in a
 *       row (64 beats). The shipped function then scores two equal windows, so its answer is 0 %,
 *       100 % or `insufficient`. That is the verdict of the window. No threshold of the rule is in
 *       this file.
 *   2 · IT MUST NOT TRUST ITS OWN WINDOW CUT. The flagged share over all windows of a record must
 *       equal the `suspiciousPct` that the shipped function gives for the whole record. A record
 *       that fails this check makes the result UNKNOWN.
 *   3 · IT MUST NOT SCORE A WINDOW WHOSE RHYTHM IS NOT ONE RHYTHM. A window that touches a rhythm
 *       change, or time with no rhythm label, is counted apart and is in no rate.
 *   4 · `--smoke` PRINTS NO SCORE. It prints time, beat count, window count and the check of 2.
 *
 * The tool writes no file. It downloads nothing. The sets are data that the caller names.
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { parseHea, readDat, readAtr, makeRealm, BEAT_CODES } from './ecg-physionet-differential.mjs';
import { makeVerdict } from './verdict-emit.mjs';
import { exitFor } from './verdict-exit.mjs';
import { isCliEntry } from './argv-guard.mjs';

const require_ = createRequire(import.meta.url);
const DexBuild = require_('./build-core.js');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = 'tools/af-screen-rhythm-study.mjs';

/** The window of the shipped screen, in beats. The tool reads windows on the same grid. */
export const W = 32;
export const SEED = 20261217;
export const BOOT = 2000;
/** Record counts of the three sets as their publishers list them. A smaller count is a partial set. */
export const EXPECTED = {
  afdb: { records: 25, withSignal: 23 },
  mitdb: { records: 48, withSignal: 48 },
  nsrdb: { records: 18, withSignal: 18 }
};
/** A record with at least this share of annotated fibrillation is class H. */
export const H_SHARE = 0.3;
/** The gates of the pre-statement. All of them read arm P. */
export const GATES = [
  {
    id: 'G1',
    what: 'window sensitivity, afdb, arm P',
    at: ['afdb', 'se'],
    min: 85,
    minLower: 80
  },
  {
    id: 'G2a',
    what: 'window specificity, nsrdb, arm P',
    at: ['nsrdb', 'sp'],
    min: 97,
    minLower: 95
  },
  {
    id: 'G2b',
    what: 'window specificity on non-AF windows, afdb, arm P',
    at: ['afdb', 'sp'],
    min: 90,
    minLower: 85
  },
  {
    id: 'G3a',
    what: 'records with no fibrillation and no flutter that read possible-af, arm P',
    at: ['records', 'zPossible'],
    max: 5
  },
  {
    id: 'G3b',
    what: 'records with a fibrillation share of 30 % or more that read possible-af, arm P',
    at: ['records', 'hPossible'],
    min: 80
  }
];

const RHYTHM = 28,
  SKIP = 59,
  NUM = 60,
  SUB = 61,
  CHN = 62,
  AUX = 63;

/* ── annotation reader with the aux text ──────────────────────────────────────────────────────
   `readAtr` of the differential tool drops the aux payload, and the rhythm label is that payload.
   This reader keeps it on the annotation that it follows. The self-test holds it to `readAtr` on
   sample and code. */
export function readAnn(buf) {
  const anns = [];
  let t = 0,
    i = 0;
  while (i + 1 < buf.length) {
    const w = buf.readUInt16LE(i);
    i += 2;
    const code = (w >> 10) & 0x3f;
    const delta = w & 0x3ff;
    if (code === 0 && delta === 0) break;
    if (code === SKIP) {
      if (i + 3 >= buf.length) break;
      t += (buf.readUInt16LE(i) << 16) | buf.readUInt16LE(i + 2);
      i += 4;
      continue;
    }
    if (code === AUX) {
      const raw = buf.subarray(i, Math.min(buf.length, i + delta));
      const z = raw.indexOf(0);
      if (anns.length) anns[anns.length - 1].aux = raw.subarray(0, z < 0 ? raw.length : z).toString('latin1');
      i += delta + (delta % 2);
      continue;
    }
    if (code === NUM || code === SUB || code === CHN) continue;
    t += delta;
    anns.push({ sample: t, code, aux: null });
  }
  return anns;
}

/** Pure: the rhythm in force, as half-open sample spans. Time before the first label has no span. */
export function rhythmSegments(anns, endSample) {
  const marks = anns.filter((a) => a.code === RHYTHM && a.aux && a.aux[0] === '(');
  const segs = [];
  for (let k = 0; k < marks.length; k++) {
    const to = k + 1 < marks.length ? marks[k + 1].sample : endSample;
    if (to > marks[k].sample) segs.push({ from: marks[k].sample, to, label: marks[k].aux.trim() });
  }
  return segs;
}

/** Pure: the class of the span [a, b] against the rhythm spans. */
export function classifySpan(segs, a, b) {
  if (!segs.length || a < segs[0].from || b > segs[segs.length - 1].to) return 'unknown';
  let af = false,
    afl = false,
    other = false;
  for (const s of segs) {
    if (s.to <= a || s.from >= b) continue;
    if (s.label === '(AFIB') af = true;
    else if (s.label === '(AFL') afl = true;
    else other = true;
  }
  if (af && !afl && !other) return 'AF';
  if (afl && !af && !other) return 'AFL';
  if (!af && !afl) return 'nonAF';
  return 'mixed';
}

/** Pure: the share of labelled time in fibrillation and in flutter. */
export function burden(segs) {
  let all = 0,
    af = 0,
    afl = 0;
  for (const s of segs) {
    const d = s.to - s.from;
    all += d;
    if (s.label === '(AFIB') af += d;
    else if (s.label === '(AFL') afl += d;
  }
  return {
    labelled: all,
    af: all ? af / all : null,
    afl: all ? afl / all : null
  };
}

/** Pure: Z no fibrillation and no flutter · F flutter only · L some fibrillation · H a share of H_SHARE or more. */
export function recordClass(b) {
  if (b.af == null) return null;
  if (b.af === 0 && b.afl === 0) return 'Z';
  if (b.af === 0) return 'F';
  return b.af >= H_SHARE ? 'H' : 'L';
}

/* ── the verdict of each window, from the shipped function ─────────────────────────────────── */
export function windowVerdicts(afScreen, rr, sqi, types, spansGap) {
  const out = [];
  const n = rr.length;
  if (n < W + 2) return out; // the shipped guard: a record this short is `insufficient` as a whole
  const twice = (x, s) => {
    const a = Array.prototype.slice.call(x, s, s + W);
    return a.concat(a);
  };
  for (let s = 0; s + W <= n; s += W) {
    const r = afScreen(twice(rr, s), twice(sqi, s), twice(types, s), spansGap ? twice(spansGap, s) : undefined);
    if (r.verdict === 'insufficient') {
      out.push({
        s,
        state: spansGap && r.windowsSpanningGap === 2 ? 'gap' : 'sparse',
        flagged: false,
        cv: null,
        hn: null
      });
      continue;
    }
    if (r.suspiciousPct !== 0 && r.suspiciousPct !== 100) throw new Error('two equal windows gave ' + r.suspiciousPct + ' %: the shipped screen is no longer a rule of one window');
    out.push({
      s,
      state: 'scored',
      flagged: r.suspiciousPct === 100,
      cv: r.irregIndex,
      hn: r.shannon
    });
  }
  return out;
}

/** The whole-record answer of the shipped function, and the check that the window cut agrees with it. */
export function wholeCheck(afScreen, rr, sqi, types, spansGap, wins, whole) {
  const w = whole || afScreen(rr, sqi, types, spansGap || undefined);
  const scored = wins.filter((x) => x.state === 'scored');
  const flagged = scored.filter((x) => x.flagged).length;
  const expect = scored.length ? +((flagged / scored.length) * 100).toFixed(1) : null;
  const gaps = wins.filter((x) => x.state === 'gap').length;
  const consistent = w.suspiciousPct === expect && (spansGap ? w.windowsSpanningGap === gaps : true);
  return { whole: w, consistent };
}

const emptyClasses = () => {
  const o = {};
  for (const c of ['AF', 'nonAF', 'AFL', 'mixed', 'unknown'])
    o[c] = {
      scored: 0,
      flagged: 0,
      sparse: 0,
      gap: 0,
      beatTypes: { N: 0, S: 0, V: 0, U: 0 }
    };
  return o;
};

/** Score one interval series. `spanOf(s)` gives the sample span of the window that starts at interval `s`. */
export function scoreSeries(afScreen, series, spanOf, segs, whole) {
  const { rr, sqi, types, spansGap } = series;
  const wins = windowVerdicts(afScreen, rr, sqi, types, spansGap);
  const chk = wholeCheck(afScreen, rr, sqi, types, spansGap, wins, whole);
  const classes = emptyClasses();
  const points = []; // [class, cv, hn] of each scored window in a pure class
  for (const w of wins) {
    const [a, b] = spanOf(w.s);
    const c = classifySpan(segs, a, b);
    const k = classes[c];
    /* The shipped rule reads every type that is not 'N' as ectopy. The table of types shows how much
       of each class the classifier typed 'S', 'V' or 'U' (a beat that it could not describe). */
    for (let j = w.s; j < w.s + W; j++) k.beatTypes[types[j]] = (k.beatTypes[types[j]] || 0) + 1; // absence-ok: a tally seeded at zero for a type not yet counted, never a measured value
    if (w.state === 'scored') {
      k.scored++;
      if (w.flagged) k.flagged++;
      if (c === 'AF' || c === 'nonAF') points.push([c === 'AF' ? 1 : 0, w.cv, w.hn]);
    } else k[w.state]++;
  }
  return {
    classes,
    points,
    windows: wins.length,
    verdict: chk.whole.verdict,
    suspiciousPct: chk.whole.suspiciousPct,
    consistent: chk.consistent
  };
}

/* ── arm R ───────────────────────────────────────────────────────────────────────────────────── */
/** Pure: the interval series of a beat annotation. Interval k runs from beat k to beat k+1. */
export function referenceSeries(beats, fs, typed) {
  const n = Math.max(0, beats.length - 1);
  const rr = new Array(n),
    sqi = new Array(n).fill(1),
    types = new Array(n);
  for (let k = 0; k < n; k++) {
    rr[k] = ((beats[k + 1].sample - beats[k].sample) * 1000) / fs;
    const c = beats[k + 1].code; // the beat that ends the interval
    types[k] = !typed || c === 1 || c === 2 || c === 3 ? 'N' : 'V';
  }
  return { rr, sqi, types, spansGap: null };
}

/** Pure: the span of a window of arm R, one beat wider on each side than its intervals. */
export function referenceSpan(beats, s) {
  const m = beats.length - 1;
  return [beats[Math.max(0, s - 1)].sample, beats[Math.min(m, s + W + 1)].sample];
}

/* ── arm P ───────────────────────────────────────────────────────────────────────────────────── */
/** The realm of the differential tool, with the morphology module that holds the screen. */
export function makeStudyRealm() {
  const ctx = makeRealm();
  const p = join(ROOT, 'ecgdex-morph.js');
  vm.runInContext(DexBuild.classicify(readFileSync(p, 'utf8')), ctx, {
    filename: 'ecgdex-morph.js'
  });
  if (!ctx.ECGMorph || typeof ctx.ECGMorph.afScreen !== 'function') throw new Error(TOOL + ': ECGMorph.afScreen did not load');
  return ctx;
}

/* `ECGDSP.analyze` publishes the answer of the screen, not the beats that the screen read. The page
   calls `ECGMorph.analyze` through the module object, so a wrapper there sees the same arguments. The
   beat types come from a second call of the shipped classifier with those arguments. The check in
   `wholeCheck` then proves that the captured series gives the published answer. */
export function installCapture(ctx) {
  const M = ctx.ECGMorph;
  const orig = M.analyze;
  const box = { last: null };
  M.analyze = function (int16, bp, fs, refIdx, rr, sqi, spansGap, opts) {
    const m = orig.apply(this, arguments);
    const rrArr = Array.from(rr);
    const cls = M.classifyBeats(int16, bp, fs, refIdx, rrArr, sqi, opts && opts.blankSpans);
    box.last = {
      rr: rrArr,
      sqi: Array.from(sqi),
      types: Array.from(cls.types),
      refIdx: Array.from(refIdx),
      spansGap: spansGap ? Array.from(spansGap) : null,
      af: m ? m.af : null
    };
    return m;
  };
  return box;
}

/** Run the shipped path over one signal in microvolts. Returns the captured series or the reason for none. */
export function runPipeline(ctx, box, int16, fs) {
  box.last = null;
  const out = ctx.ECGDSP.analyze({
    int16,
    fs,
    t0Ms: 0,
    durSec: int16.length / fs,
    gaps: []
  });
  if (!out || !out.morph || !out.morph.af) return { cap: null, why: 'the path returned no screen result' };
  if (!box.last || !box.last.af) return { cap: null, why: 'the capture saw no morphology call' };
  const a = out.morph.af,
    b = box.last.af;
  if (a.verdict !== b.verdict || a.suspiciousPct !== b.suspiciousPct) return { cap: null, why: 'the captured call is not the published call' };
  return { cap: box.last, why: null };
}

/** Pure: the span of a window of arm P. Interval k belongs to detected beat k; one beat of margin on each side. */
export function pipelineSpan(refIdx, s) {
  const m = refIdx.length - 1;
  return [Math.round(refIdx[Math.max(0, s - 1)]), Math.round(refIdx[Math.min(m, s + W)])];
}

/** Pure: channel 0 in microvolts, cut one second after the last reference beat. */
export function toMicrovolts(sig, s0, endCut) {
  const n = Math.min(sig.length, endCut);
  const int16 = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const uv = ((sig[i] - s0.zero) / s0.gain) * 1000;
    int16[i] = Math.max(-32768, Math.min(32767, Math.round(uv)));
  }
  return int16;
}

/* ── statistics ──────────────────────────────────────────────────────────────────────────────── */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pct = (k, n) => (n ? (100 * k) / n : null);

/** Pooled rate with a record bootstrap. `pick(row)` gives [hits, trials] of one record. */
export function pooledRate(rows, pick, seed = SEED, B = BOOT) {
  let k = 0,
    n = 0;
  const pairs = rows.map(pick);
  for (const [a, b] of pairs) {
    k += a;
    n += b;
  }
  const res = {
    k,
    n,
    pct: pct(k, n),
    lo: null,
    hi: null,
    recordsWithTrials: pairs.filter((p) => p[1] > 0).length,
    resamplesEmpty: 0
  };
  if (!n || pairs.length < 2) return res;
  const rnd = mulberry32(seed);
  const vals = [];
  for (let b = 0; b < B; b++) {
    let kk = 0,
      nn = 0;
    for (let j = 0; j < pairs.length; j++) {
      const p = pairs[Math.floor(rnd() * pairs.length)];
      kk += p[0];
      nn += p[1];
    }
    if (nn) vals.push((100 * kk) / nn);
    else res.resamplesEmpty++;
  }
  vals.sort((x, y) => x - y);
  if (vals.length) {
    res.lo = vals[Math.floor(0.025 * (vals.length - 1))];
    res.hi = vals[Math.ceil(0.975 * (vals.length - 1))];
  }
  return res;
}

/** Pure: mid-ranks, 1-based. */
export function ranks(v) {
  const idx = v.map((x, i) => i).sort((a, b) => v[a] - v[b]);
  const r = new Array(v.length);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && v[idx[j + 1]] === v[idx[i]]) j++;
    const mid = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) r[idx[k]] = mid;
    i = j + 1;
  }
  return r;
}

/** Pure: area under the ROC curve of `score` for label 1 against label 0 (Mann-Whitney, ties at one half). */
export function auc(labels, score) {
  let n1 = 0,
    n0 = 0;
  for (const l of labels) l ? n1++ : n0++;
  if (!n1 || !n0) return null;
  const r = ranks(score);
  let s = 0;
  for (let i = 0; i < labels.length; i++) if (labels[i]) s += r[i];
  return (s - (n1 * (n1 + 1)) / 2) / (n1 * n0);
}

/** Pure: Spearman rank correlation. */
export function spearman(x, y) {
  if (x.length < 3) return null;
  const a = ranks(x),
    b = ranks(y);
  const m = (v) => v.reduce((p, q) => p + q, 0) / v.length;
  const ma = m(a),
    mb = m(b);
  let sab = 0,
    saa = 0,
    sbb = 0;
  for (let i = 0; i < a.length; i++) {
    sab += (a[i] - ma) * (b[i] - mb);
    saa += (a[i] - ma) ** 2;
    sbb += (b[i] - mb) ** 2;
  }
  return saa && sbb ? sab / Math.sqrt(saa * sbb) : null;
}

const median = (v) => {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/** Pure: the tables of one arm from its record rows. */
export function summarizeArm(rows) {
  const sets = {};
  for (const set of Object.keys(EXPECTED)) {
    const rs = rows.filter((r) => r.set === set);
    if (!rs.length) continue;
    const se = pooledRate(rs, (r) => [r.classes.AF.flagged, r.classes.AF.scored]);
    const sp = pooledRate(rs, (r) => [r.classes.nonAF.scored - r.classes.nonAF.flagged, r.classes.nonAF.scored]);
    const per = (c, f) => rs.filter((r) => r.classes[c].scored >= 10).map((r) => f(r.classes[c]));
    const seRec = per('AF', (k) => pct(k.flagged, k.scored));
    const spRec = per('nonAF', (k) => pct(k.scored - k.flagged, k.scored));
    const tot = (c, f) => rs.reduce((p, r) => p + r.classes[c][f], 0);
    const labels = [],
      cv = [],
      hn = [];
    for (const r of rs)
      for (const p of r.points) {
        labels.push(p[0]);
        cv.push(p[1]);
        hn.push(p[2]);
      }
    const notScored = {};
    for (const c of ['AF', 'nonAF', 'AFL', 'mixed', 'unknown']) {
      const beatTypes = {};
      for (const r of rs) for (const [t, v] of Object.entries(r.classes[c].beatTypes)) beatTypes[t] = (beatTypes[t] || 0) + v; // absence-ok: a tally seeded at zero for a type not yet counted, never a measured value
      notScored[c] = {
        scored: tot(c, 'scored'),
        flagged: tot(c, 'flagged'),
        sparse: tot(c, 'sparse'),
        gap: tot(c, 'gap'),
        beatTypes
      };
    }
    sets[set] = {
      records: rs.length,
      se,
      sp,
      sePerRecord: {
        n: seRec.length,
        median: median(seRec),
        min: seRec.length ? Math.min(...seRec) : null,
        max: seRec.length ? Math.max(...seRec) : null
      },
      spPerRecord: {
        n: spRec.length,
        median: median(spRec),
        min: spRec.length ? Math.min(...spRec) : null,
        max: spRec.length ? Math.max(...spRec) : null
      },
      windows: notScored,
      aucCv: auc(labels, cv),
      aucEntropy: auc(labels, hn)
    };
  }
  const byClass = {};
  for (const c of ['Z', 'F', 'L', 'H']) {
    const rs = rows.filter((r) => r.recordClass === c);
    const cnt = (v) => rs.filter((r) => r.verdict === v).length;
    byClass[c] = {
      n: rs.length,
      'no-af': cnt('no-af'),
      'occasional-irregular': cnt('occasional-irregular'),
      'possible-af': cnt('possible-af'),
      insufficient: cnt('insufficient')
    };
  }
  const withPct = rows.filter((r) => r.suspiciousPct != null && r.burdenAf != null);
  return {
    sets,
    records: {
      byClass,
      zPossible: pct(byClass.Z['possible-af'], byClass.Z.n),
      hPossible: pct(byClass.H['possible-af'], byClass.H.n),
      spearman: spearman(
        withPct.map((r) => r.burdenAf),
        withPct.map((r) => r.suspiciousPct)
      ),
      spearmanN: withPct.length
    },
    inconsistent: rows.filter((r) => !r.consistent).map((r) => r.set + '/' + r.id)
  };
}

/** Pure: the gates of the pre-statement over the summary of arm P, and the status they give. */
export function judge(armP, scope) {
  const gates = GATES.map((g) => {
    const node = g.at[0] === 'records' ? armP && armP.records : armP && armP.sets[g.at[0]];
    const v = node ? node[g.at[1]] : null;
    const value = v != null && typeof v === 'object' ? v.pct : v;
    const lower = v != null && typeof v === 'object' ? v.lo : null;
    let met = null;
    if (value != null) {
      if (g.max != null) met = value <= g.max;
      else met = value >= g.min && (g.minLower == null || (lower != null && lower >= g.minLower));
    }
    return {
      id: g.id,
      what: g.what,
      value,
      lower,
      min: g.min == null ? null : g.min,
      minLower: g.minLower == null ? null : g.minLower,
      max: g.max == null ? null : g.max,
      met
    };
  });
  const scored = scope ? scope.scored : 0;
  const eligible = Object.values(EXPECTED).reduce((p, e) => p + e.withSignal, 0);
  const missed = gates.filter((g) => g.met === false).map((g) => g.id);
  const unread = gates.filter((g) => g.met === null).map((g) => g.id);
  let status, reason;
  if (!scored) {
    status = 'NOT_RUN';
    reason = 'no record scored in arm P';
  } else if (armP.inconsistent.length) {
    status = 'UNKNOWN';
    reason = 'the window cut disagrees with the shipped whole-record answer on ' + armP.inconsistent.length + ' record(s): ' + armP.inconsistent.join(', ');
  } else if (missed.length) {
    status = 'FAIL';
    reason = 'gate(s) missed: ' + missed.join(', ');
  } else if (unread.length || scored < eligible || (scope.refused && scope.refused.length)) {
    status = 'UNKNOWN';
    reason = unread.length ? 'gate(s) with no population: ' + unread.join(', ') : 'partial data: ' + scored + ' of ' + eligible + ' records with signal were scored';
  } else {
    status = 'PASS';
    reason = null;
  }
  return { gates, missed, unread, status, reason, scored, eligible };
}

export function verdictObject(j, { commit, commitReason, at } = {}) {
  return makeVerdict({
    gate: 'af-screen-rhythm-study',
    status: j.status,
    scope: 'internal',
    population: {
      checked: j.status === 'NOT_RUN' ? 0 : j.scored,
      eligible: j.eligible,
      excluded: j.status === 'NOT_RUN' ? j.eligible : j.eligible - j.scored
    },
    criterion: {
      name: 'gates of the pre-statement missed in arm P (G1, G2a, G2b, G3a, G3b)',
      threshold: 0,
      unit: 'gates',
      direction: 'lte'
    },
    result: j.status === 'NOT_RUN' ? null : { missed: j.missed.length, gates: j.gates },
    evidence: [TOOL, 'pre-statements/2026-12-17-af-screen-rhythm-study.md'],
    reason: j.reason,
    tool: TOOL,
    commit,
    commitReason,
    at
  });
}

export function verdictSample() {
  const rate = (p, lo) => ({ k: 0, n: 0, pct: p, lo, hi: 100 });
  const armP = {
    sets: {
      afdb: { se: rate(91, 86), sp: rate(93, 88) },
      nsrdb: { sp: rate(98.2, 96.1) }
    },
    records: { zPossible: 0, hPossible: 90 },
    inconsistent: []
  };
  return verdictObject(judge(armP, { scored: 89, refused: [] }), {
    commit: null,
    commitReason: '--verdict-sample: synthetic summary, no code identity claimed',
    at: '2026-12-17T00:00:00Z'
  });
}

/* ── the sets ────────────────────────────────────────────────────────────────────────────────── */
function recordIds(dir) {
  return readdirSync(dir)
    .filter((f) => /^[0-9A-Za-z]+\.hea$/.test(f))
    .map((f) => f.slice(0, -4))
    .sort();
}

function loadRecord(dir, id, set) {
  const heaText = readFileSync(join(dir, id + '.hea'), 'utf8');
  const first = heaText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'))
    .split(/\s+/);
  const nsig = Number(first[1]);
  const fs = Number(String(first[2]).split('/')[0]);
  const nsamp = Number(first[3]) || 0; // absence-ok: 0 marks a header with no sample count; the reader below then takes the last beat as the end and publishes no zero
  const f = (ext) => join(dir, id + '.' + ext);
  const beatExt = set === 'afdb' ? (existsSync(f('qrsc')) ? 'qrsc' : 'qrs') : 'atr';
  const beats = readAnn(readFileSync(f(beatExt))).filter((a) => BEAT_CODES.has(a.code));
  const last = beats.length ? beats[beats.length - 1].sample : 0;
  /* nsrdb has no rhythm labels. Its publisher states that the subjects had no significant arrhythmia,
     so the span of its beat annotation is one non-AF span by declaration. */
  const segs = set === 'nsrdb' ? (beats.length > 1 ? [{ from: beats[0].sample, to: last, label: '(N' }] : []) : rhythmSegments(readAnn(readFileSync(f('atr'))), nsamp > 0 ? nsamp : last);
  return {
    id,
    set,
    fs,
    nsig,
    heaText,
    beatExt,
    beats,
    last,
    segs,
    hasSignal: nsig >= 1 && existsSync(f('dat')),
    datPath: f('dat')
  };
}

function rowOf(rec, sc) {
  const b = burden(rec.segs);
  return {
    set: rec.set,
    id: rec.id,
    classes: sc.classes,
    points: sc.points,
    windows: sc.windows,
    verdict: sc.verdict,
    suspiciousPct: sc.suspiciousPct,
    consistent: sc.consistent,
    burdenAf: b.af,
    burdenAfl: b.afl,
    recordClass: recordClass(b)
  };
}

function runStudy(dirs, { smoke = 0, log = () => {} } = {}) {
  const ctx = makeStudyRealm();
  const box = installCapture(ctx);
  const afScreen = ctx.ECGMorph.afScreen;
  const rows = { R1: [], R2: [], P: [] };
  const refused = [];
  const found = {};
  for (const set of Object.keys(EXPECTED)) {
    if (!dirs[set]) continue;
    let ids = recordIds(dirs[set]);
    found[set] = ids.length;
    if (smoke) ids = ids.slice(0, smoke);
    for (const id of ids) {
      const rec = loadRecord(dirs[set], id, set);
      if (!smoke) {
        if (rec.beats.length > W + 2) {
          rows.R1.push(
            rowOf(
              rec,
              scoreSeries(afScreen, referenceSeries(rec.beats, rec.fs, false), (s) => referenceSpan(rec.beats, s), rec.segs)
            )
          );
          if (set !== 'afdb')
            rows.R2.push(
              rowOf(
                rec,
                scoreSeries(afScreen, referenceSeries(rec.beats, rec.fs, true), (s) => referenceSpan(rec.beats, s), rec.segs)
              )
            );
        } else
          refused.push({
            arm: 'R',
            record: set + '/' + id,
            why: 'fewer reference beats than one window needs'
          });
      }
      if (!rec.hasSignal) {
        log(set + '/' + id + ': no signal file, arm R only');
        continue;
      }
      const t0 = Date.now();
      const head = parseHea(rec.heaText);
      const sig = readDat(readFileSync(rec.datPath), head.nsig, head.signals[0].format)[0];
      const int16 = toMicrovolts(sig, head.signals[0], rec.last + Math.round(rec.fs));
      const run = runPipeline(ctx, box, int16, rec.fs);
      if (!run.cap) {
        refused.push({ arm: 'P', record: set + '/' + id, why: run.why });
        log(set + '/' + id + ': arm P refused: ' + run.why);
        continue;
      }
      const cap = run.cap;
      const sc = scoreSeries(afScreen, cap, (s) => pipelineSpan(cap.refIdx, s), rec.segs, cap.af);
      rows.P.push(rowOf(rec, sc));
      log(
        set +
          '/' +
          id +
          ': ' +
          ((Date.now() - t0) / 1000).toFixed(0) +
          ' s, ' +
          cap.rr.length +
          ' intervals, ' +
          sc.windows +
          ' windows, window cut ' +
          (sc.consistent ? 'agrees' : 'DISAGREES') +
          ' with the shipped answer'
      );
    }
  }
  return { rows, refused, found };
}

/* ── print ───────────────────────────────────────────────────────────────────────────────────── */
const f1 = (v) => (v == null ? '—' : v.toFixed(1));
const f3 = (v) => (v == null ? '—' : v.toFixed(3));
const rateLine = (r) => f1(r.pct) + ' % (' + r.k + ' of ' + r.n + ' windows, ' + r.recordsWithTrials + ' records; 95 % ' + f1(r.lo) + ' to ' + f1(r.hi) + ')';

function printArm(name, sum) {
  console.log('\n── arm ' + name + ' ──');
  for (const [set, s] of Object.entries(sum.sets)) {
    console.log('  ' + set + ' · ' + s.records + ' records');
    console.log('    sensitivity on AF windows      ' + rateLine(s.se));
    console.log('    specificity on non-AF windows  ' + rateLine(s.sp));
    console.log(
      '    per record (10+ windows): sensitivity median ' +
        f1(s.sePerRecord.median) +
        ' [' +
        f1(s.sePerRecord.min) +
        ' to ' +
        f1(s.sePerRecord.max) +
        '], n ' +
        s.sePerRecord.n +
        ' · specificity median ' +
        f1(s.spPerRecord.median) +
        ' [' +
        f1(s.spPerRecord.min) +
        ' to ' +
        f1(s.spPerRecord.max) +
        '], n ' +
        s.spPerRecord.n
    );
    console.log('    area under the curve, AF against non-AF windows: interval CV ' + f3(s.aucCv) + ' · interval-change entropy ' + f3(s.aucEntropy));
    for (const c of ['AF', 'nonAF', 'AFL', 'mixed', 'unknown']) {
      const k = s.windows[c];
      const nb = Object.values(k.beatTypes).reduce((p, q) => p + q, 0);
      const share = Object.entries(k.beatTypes)
        .map(([t, v]) => t + ' ' + f1(pct(v, nb)) + ' %')
        .join(' · ');
      console.log(
        '    windows ' + c.padEnd(7) + ' scored ' + k.scored + ' · flagged ' + k.flagged + ' · too few usable beats ' + k.sparse + ' · across a gap ' + k.gap + (nb ? ' · beat types: ' + share : '')
      );
    }
  }
  console.log('  record verdict against the record class (Z none · F flutter only · L fibrillation under 30 % · H 30 % or more)');
  for (const c of ['Z', 'F', 'L', 'H']) {
    const k = sum.records.byClass[c];
    console.log(
      '    ' + c + ' · n ' + k.n + ' · no-af ' + k['no-af'] + ' · occasional-irregular ' + k['occasional-irregular'] + ' · possible-af ' + k['possible-af'] + ' · insufficient ' + k.insufficient
    );
  }
  console.log('    rank correlation of the flagged share with the fibrillation share: ' + f3(sum.records.spearman) + ' over ' + sum.records.spearmanN + ' records');
  if (sum.inconsistent.length) console.log('  ⚠ window cut disagrees with the shipped answer: ' + sum.inconsistent.join(', '));
}

/* ── self-test ───────────────────────────────────────────────────────────────────────────────── */
function packAnn(list) {
  const words = [];
  let t = 0;
  for (const a of list) {
    let d = a.sample - t;
    if (d > 1023) {
      words.push((SKIP << 10) | 0, (d >>> 16) & 0xffff, d & 0xffff);
      d = 0;
    }
    words.push((a.code << 10) | d);
    t = a.sample;
    if (a.aux != null) {
      const bytes = Buffer.from(a.aux + '\0', 'latin1');
      words.push((AUX << 10) | bytes.length);
      const padded = Buffer.concat([bytes, Buffer.alloc(bytes.length % 2)]);
      for (let i = 0; i < padded.length; i += 2) words.push(padded.readUInt16LE(i));
    }
  }
  words.push(0);
  const buf = Buffer.alloc(words.length * 2);
  words.forEach((w, i) => buf.writeUInt16LE(w & 0xffff, i * 2));
  return buf;
}

function synthEcg(beatSamples, n, rnd) {
  const x = new Int16Array(n);
  for (let i = 0; i < n; i++) x[i] = Math.round((rnd() - 0.5) * 20);
  for (const p of beatSamples) {
    for (let d = -8; d <= 8; d++) if (p + d >= 0 && p + d < n) x[p + d] += Math.round(1200 * Math.exp(-((d / 2.2) ** 2)) - 150 * Math.exp(-(((d - 5) / 2) ** 2)));
    for (let d = 30; d <= 100; d++) if (p + d < n) x[p + d] += Math.round(220 * Math.exp(-(((d - 62) / 16) ** 2)));
  }
  return x;
}

function selftest() {
  let pass = 0,
    fail = 0;
  const ok = (name, cond, detail) => {
    if (cond) {
      pass++;
      console.log('  ✓ ' + name);
    } else {
      fail++;
      console.log('  ✗ ' + name + (detail === undefined ? '' : '  — ' + detail));
    }
  };
  console.log('af-screen-rhythm-study · self-test (synthetic input only)\n');

  // 1 · the annotation reader
  const list = [
    { sample: 10, code: RHYTHM, aux: '(N' },
    { sample: 100, code: 1 },
    { sample: 5000, code: 5 },
    { sample: 5200, code: RHYTHM, aux: '(AFIB' },
    { sample: 5300, code: 1 }
  ];
  const buf = packAnn(list);
  const mine = readAnn(buf);
  const theirs = readAtr(buf);
  ok(
    'reader: the samples and codes equal the reader of the differential tool',
    JSON.stringify(mine.map((a) => [a.sample, a.code])) === JSON.stringify(theirs.map((a) => [a.sample, a.code])) && mine.length === 5
  );
  ok('reader: a long step keeps its time (5000) and the aux text stays on its annotation', mine[2].sample === 5000 && mine[0].aux === '(N' && mine[3].aux === '(AFIB' && mine[1].aux === null);

  // 2 · rhythm spans and window classes
  const segs = rhythmSegments(mine, 9000);
  ok('rhythm: two spans, the last one ends at the record end', segs.length === 2 && segs[0].from === 10 && segs[0].to === 5200 && segs[1].to === 9000 && segs[1].label === '(AFIB');
  ok('class: a span in fibrillation is AF', classifySpan(segs, 5200, 6000) === 'AF');
  ok('class: a span in normal rhythm is nonAF', classifySpan(segs, 10, 5200) === 'nonAF');
  ok('class: a span across the change is mixed', classifySpan(segs, 5000, 5400) === 'mixed');
  ok('class: a span that starts before the first label is unknown', classifySpan(segs, 0, 100) === 'unknown');
  ok('class: a span past the record end is unknown', classifySpan(segs, 8000, 9001) === 'unknown');
  const segs3 = [
    { from: 0, to: 100, label: '(AFL' },
    { from: 100, to: 200, label: '(AFIB' },
    { from: 200, to: 1000, label: '(B' }
  ];
  ok('class: flutter is its own class, and flutter with fibrillation is mixed', classifySpan(segs3, 0, 100) === 'AFL' && classifySpan(segs3, 50, 150) === 'mixed');
  ok('class: a rhythm that is neither (bigeminy) is nonAF', classifySpan(segs3, 200, 900) === 'nonAF');
  const b3 = burden(segs3);
  ok('burden: shares of labelled time', b3.labelled === 1000 && b3.af === 0.1 && b3.afl === 0.1);
  ok(
    'record class: Z, F, L and H',
    recordClass({ af: 0, afl: 0 }) === 'Z' &&
      recordClass({ af: 0, afl: 0.2 }) === 'F' &&
      recordClass({ af: 0.29, afl: 0 }) === 'L' &&
      recordClass({ af: 0.3, afl: 0 }) === 'H' &&
      recordClass({ af: null, afl: null }) === null
  );

  // 3 · window verdicts come from the shipped function
  const ctx = makeStudyRealm();
  const afScreen = ctx.ECGMorph.afScreen;
  const rnd = mulberry32(7);
  const steady = () => 1000;
  const wild = () => 450 + Math.floor(rnd() * 700);
  const mk = (n, f) => Array.from({ length: n }, f);
  const rrA = mk(W * 3, steady).concat(mk(W * 3, wild));
  const ones = new Array(rrA.length).fill(1);
  const allN = new Array(rrA.length).fill('N');
  const wv = windowVerdicts(afScreen, rrA, ones, allN, null);
  ok('windows: six windows, the steady three are not flagged', wv.length === 6 && wv.slice(0, 3).every((w) => w.state === 'scored' && !w.flagged));
  ok(
    'windows: the three irregular windows are flagged by the shipped rule',
    wv.slice(3).every((w) => w.state === 'scored' && w.flagged),
    JSON.stringify(wv.slice(3))
  );
  const chkA = wholeCheck(afScreen, rrA, ones, allN, null, wv);
  ok('check: the window cut gives the whole-record answer of the shipped function (50 %)', chkA.consistent && chkA.whole.suspiciousPct === 50);
  const bad = wv.map((w, i) => (i === 3 ? { ...w, flagged: false } : w));
  ok('check: one changed window verdict is seen as a disagreement', wholeCheck(afScreen, rrA, ones, allN, null, bad).consistent === false);
  const lowQ = ones.map((v, i) => (i < W ? 0 : v));
  ok('windows: a window of low-quality beats is `sparse`, not a clean window', windowVerdicts(afScreen, rrA, lowQ, allN, null)[0].state === 'sparse');
  const gapMask = ones.map((v, i) => (i === W + 3 ? 1 : 0));
  const wg = windowVerdicts(afScreen, rrA, ones, allN, gapMask);
  ok('windows: a window with a gap interval is `gap`', wg[1].state === 'gap' && wg[0].state === 'scored' && wholeCheck(afScreen, rrA, ones, allN, gapMask, wg).consistent);
  const ect = allN.map((t, i) => (i >= W * 3 && i % 2 ? 'V' : t));
  ok(
    'windows: the ectopy share of the shipped rule reaches the window verdict',
    windowVerdicts(afScreen, rrA, ones, ect, null)
      .slice(3)
      .every((w) => w.state === 'scored' && !w.flagged)
  );
  ok('windows: a series shorter than the shipped guard has no window', windowVerdicts(afScreen, mk(W + 1, steady), ones, allN, null).length === 0);

  // 4 · the known answer of arm R: 20 steady windows under (N, 20 irregular windows under (AFIB
  const fs = 250;
  const rr4 = mk(W * 20, steady).concat(mk(W * 20, wild));
  const beats = [{ sample: 1000, code: 1 }];
  for (const v of rr4)
    beats.push({
      sample: beats[beats.length - 1].sample + Math.round((v * fs) / 1000),
      code: 1
    });
  const change = beats[W * 20].sample;
  const segs4 = [
    { from: 0, to: change, label: '(N' },
    { from: change, to: beats[beats.length - 1].sample + 1, label: '(AFIB' }
  ];
  const ser4 = referenceSeries(beats, fs, false);
  ok('arm R: the intervals come back in milliseconds', ser4.rr.length === W * 40 && ser4.rr[0] === 1000);
  const sc4 = scoreSeries(afScreen, ser4, (s) => referenceSpan(beats, s), segs4);
  ok('arm R known answer: 19 non-AF windows, none flagged', sc4.classes.nonAF.scored === 19 && sc4.classes.nonAF.flagged === 0, JSON.stringify(sc4.classes.nonAF));
  ok('arm R known answer: 19 AF windows, all flagged', sc4.classes.AF.scored === 19 && sc4.classes.AF.flagged === 19, JSON.stringify(sc4.classes.AF));
  ok('arm R known answer: the two windows at the rhythm change are mixed and in no rate', sc4.classes.mixed.scored === 2 && sc4.classes.unknown.scored === 0 && sc4.consistent);
  const planted = scoreSeries(afScreen, ser4, (s) => referenceSpan(beats, s), [{ from: 0, to: beats[beats.length - 1].sample + 1, label: '(N' }]);
  ok('arm R planted error: with every window labelled normal, specificity reads 20 of 40', planted.classes.nonAF.scored === 40 && planted.classes.nonAF.flagged === 20);
  const typed = referenceSeries(
    [
      { sample: 0, code: 1 },
      { sample: 250, code: 5 },
      { sample: 500, code: 2 },
      { sample: 750, code: 3 }
    ],
    fs,
    true
  );
  ok('arm R2: the type of an interval is the type of the beat that ends it', typed.types.join('') === 'VNN');

  // 5 · statistics
  const rowsS = [{ a: [9, 10] }, { a: [5, 10] }, { a: [0, 0] }];
  const pr = pooledRate(rowsS, (r) => r.a);
  const pr2 = pooledRate(rowsS, (r) => r.a);
  ok('rate: pooled over records, 14 of 20 is 70 %, two records with trials', pr.k === 14 && pr.n === 20 && pr.pct === 70 && pr.recordsWithTrials === 2);
  ok('rate: the record bootstrap is the same on a second run and brackets the rate', pr.lo === pr2.lo && pr.hi === pr2.hi && pr.lo <= 70 && pr.hi >= 70 && pr.lo >= 50 && pr.hi <= 90);
  ok('rate: no trials gives no rate', pooledRate([{ a: [0, 0] }], (r) => r.a).pct === null);
  ok('auc: full separation is 1, none is 0.5, reversed is 0', auc([0, 0, 1, 1], [1, 2, 3, 4]) === 1 && auc([0, 1, 0, 1], [5, 5, 5, 5]) === 0.5 && auc([1, 1, 0, 0], [1, 2, 3, 4]) === 0);
  ok('auc: one class alone gives none', auc([1, 1], [1, 2]) === null);
  ok('spearman: a monotone pair is 1 and a reversed pair is -1', spearman([1, 2, 3, 4], [10, 20, 25, 90]) === 1 && spearman([1, 2, 3, 4], [9, 7, 5, 1]) === -1);

  // 6 · the gates
  const rate = (p, lo) => ({ k: 1, n: 1, pct: p, lo, hi: 100 });
  const good = () => ({
    sets: {
      afdb: { se: rate(91, 86), sp: rate(93, 88) },
      nsrdb: { sp: rate(98.2, 96.1) }
    },
    records: { zPossible: 0, hPossible: 90 },
    inconsistent: []
  });
  const full = { scored: 89, refused: [] };
  ok('gates: every gate met over the full sets is PASS', judge(good(), full).status === 'PASS');
  const g1 = good();
  g1.sets.afdb.se = rate(91, 79.9);
  ok('gates: a lower bound under its floor misses G1 and reads FAIL', judge(g1, full).status === 'FAIL' && judge(g1, full).missed.join() === 'G1');
  const g3 = good();
  g3.records.zPossible = 5.1;
  ok('gates: a false-alarm share over 5 % misses G3a', judge(g3, full).missed.join() === 'G3a');
  const g5 = good();
  g5.records.zPossible = 5;
  ok('gates: the floors are inclusive', judge(g5, full).status === 'PASS');
  ok('gates: met gates over a partial set read UNKNOWN, never PASS', judge(good(), { scored: 88, refused: [] }).status === 'UNKNOWN');
  const gi = good();
  gi.inconsistent = ['afdb/x'];
  ok('gates: a record whose window cut disagrees reads UNKNOWN', judge(gi, full).status === 'UNKNOWN');
  const gn = good();
  delete gn.sets.nsrdb;
  ok('gates: a gate with no population reads UNKNOWN and names the gate', judge(gn, full).status === 'UNKNOWN' && judge(gn, full).unread.join() === 'G2a');
  ok('gates: nothing scored reads NOT_RUN', judge(null, { scored: 0 }).status === 'NOT_RUN');
  const vs = verdictSample();
  ok('object: the sample verdict is a valid tepna.verdict/1 with status PASS', vs.status === 'PASS' && vs.schema === 'tepna.verdict/1');
  const vf = verdictObject(judge(g1, full), {
    commit: null,
    commitReason: 'self-test',
    at: '2026-12-17T00:00:00Z'
  });
  ok('object: a missed gate is FAIL with exit 1 and counts 1', vf.status === 'FAIL' && vf.result.missed === 1 && exitFor(vf.status) === 1);

  // 7 · arm P end to end: a synthetic ECG through the shipped path
  const box = installCapture(ctx);
  const rr7 = mk(W * 9, () => 1000 + Math.floor(rnd() * 21) - 10).concat(mk(W * 9, wild));
  const bs = [500];
  for (const v of rr7) bs.push(bs[bs.length - 1] + Math.round((v * fs) / 1000));
  const sig = synthEcg(bs, bs[bs.length - 1] + fs, mulberry32(11));
  const run = runPipeline(ctx, box, sig, fs);
  ok('arm P: the shipped path returns a screen result and the capture is the published call', !!run.cap, run.why);
  if (run.cap) {
    const cap = run.cap;
    ok('arm P: the detector finds the synthetic beats (within 2 %)', Math.abs(cap.refIdx.length - bs.length) <= 0.02 * bs.length, cap.refIdx.length + ' against ' + bs.length);
    const change7 = bs[W * 9];
    const segs7 = [
      { from: 0, to: change7, label: '(N' },
      { from: change7, to: sig.length, label: '(AFIB' }
    ];
    const sc7 = scoreSeries(afScreen, cap, (s) => pipelineSpan(cap.refIdx, s), segs7, cap.af);
    ok('arm P: the window cut agrees with the published whole-record answer', sc7.consistent, JSON.stringify(cap.af));
    const nTypes = (c) => Object.values(sc7.classes[c].beatTypes).reduce((p, q) => p + q, 0);
    const nWins = (c) => sc7.classes[c].scored + sc7.classes[c].sparse + sc7.classes[c].gap;
    ok('arm P: windows fall in both classes', nWins('AF') >= 5 && nWins('nonAF') >= 5, JSON.stringify(sc7.classes));
    ok('arm P: the table of beat types holds every beat of every window', nTypes('AF') === nWins('AF') * W && nTypes('nonAF') === nWins('nonAF') * W);
    /* No assertion here says that the shipped path flags the irregular half. That is the question of
       the study, and a self-test that answered it on a made-up signal would be a claim. */
    ok('arm P: the span of a window is in samples of the signal', pipelineSpan(cap.refIdx, 0)[0] >= 0 && pipelineSpan(cap.refIdx, 0)[1] < sig.length);
  }
  const mv = toMicrovolts([1024, 1224, 824], { zero: 1024, gain: 200 }, 2);
  ok('signal: microvolts from gain and zero, cut at the stated end', mv.length === 2 && mv[0] === 0 && mv[1] === 1000);

  console.log('\n  ⚠ No rate of the screen on real ECG is in this output. The self-test proves the scoring, not the screen.');
  if (fail) {
    console.log('\n' + fail + ' of ' + (pass + fail) + ' selftests FAILED');
    return 1;
  }
  console.log('\nall ' + pass + ' selftests passed');
  return 0;
}

/* ── main ────────────────────────────────────────────────────────────────────────────────────── */
const VALUED = ['--afdb', '--mitdb', '--nsrdb', '--smoke'];
const BOOLEAN = ['--selftest', '--verdict-sample', '--json', '--records'];

function main(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (VALUED.includes(argv[i])) i++;
    else if (!BOOLEAN.includes(argv[i])) {
      console.error(TOOL + ': unknown argument ' + argv[i] + '. Known: ' + VALUED.concat(BOOLEAN).join(' '));
      return 2;
    }
  }
  const has = (f) => argv.includes(f);
  const val = (f) => (argv.indexOf(f) >= 0 ? argv[argv.indexOf(f) + 1] : null);
  if (has('--selftest')) return selftest();
  if (has('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample()));
    return 0;
  }
  const dirs = {
    afdb: val('--afdb'),
    mitdb: val('--mitdb'),
    nsrdb: val('--nsrdb')
  };
  for (const [k, d] of Object.entries(dirs))
    if (d && !existsSync(d)) {
      console.error(TOOL + ': --' + k + ' ' + d + ' does not exist');
      return 2;
    }
  const json = has('--json');
  const smoke = val('--smoke') ? Number(val('--smoke')) : 0;
  if (val('--smoke') && !(Number.isInteger(smoke) && smoke > 0)) {
    console.error(TOOL + ': --smoke needs a whole number above 0');
    return 2;
  }
  if (!dirs.afdb && !dirs.mitdb && !dirs.nsrdb) {
    const v = verdictObject(judge(null, { scored: 0 }));
    if (json) console.log(JSON.stringify(v, null, 2));
    else console.log('⊘ NOT RUN: no set named. Give --afdb DIR, --mitdb DIR and --nsrdb DIR. A skip is not a pass.');
    return 0;
  }
  if (smoke) {
    console.log('smoke run: the first ' + smoke + ' record(s) of each set through arm P. No score is printed.');
    const r = runStudy(dirs, { smoke, log: (m) => console.log('  ' + m) });
    console.log('records through arm P: ' + r.rows.P.length + ' · refused: ' + r.refused.length + ' · window cut disagrees on: ' + r.rows.P.filter((x) => !x.consistent).length);
    return 0;
  }
  const res = runStudy(dirs, {
    log: json ? () => {} : (m) => console.error('  ' + m)
  });
  const sums = {
    R1: summarizeArm(res.rows.R1),
    R2: summarizeArm(res.rows.R2),
    P: summarizeArm(res.rows.P)
  };
  const j = judge(sums.P, {
    scored: res.rows.P.length,
    refused: res.refused.filter((x) => x.arm === 'P')
  });
  const v = verdictObject(j);
  const recordTable = (rows) =>
    rows.map((r) => ({
      set: r.set,
      id: r.id,
      recordClass: r.recordClass,
      burdenAf: r.burdenAf,
      burdenAfl: r.burdenAfl,
      verdict: r.verdict,
      suspiciousPct: r.suspiciousPct,
      windows: r.windows,
      classes: r.classes,
      consistent: r.consistent
    }));
  if (json) {
    console.log(
      JSON.stringify(
        {
          verdict: v,
          found: res.found,
          expected: EXPECTED,
          refused: res.refused,
          arms: sums,
          records: {
            R1: recordTable(res.rows.R1),
            R2: recordTable(res.rows.R2),
            P: recordTable(res.rows.P)
          }
        },
        null,
        1
      )
    );
    return exitFor(v.status);
  }
  console.log('af-screen-rhythm-study · the shipped AF screen against annotated rhythm');
  for (const [set, e] of Object.entries(EXPECTED))
    console.log('  ' + set + ': ' + (res.found[set] == null ? 'not named' : res.found[set] + ' records found') + ' (the publisher lists ' + e.records + ', ' + e.withSignal + ' with signal)');
  printArm('R1 (reference beats, every beat typed normal)', sums.R1);
  printArm('R2 (reference beats, types from the annotation; two sets)', sums.R2);
  printArm('P (the shipped path from raw ECG)', sums.P);
  if (res.refused.length) {
    console.log('\nrefused:');
    for (const x of res.refused) console.log('  arm ' + x.arm + ' · ' + x.record + ' · ' + x.why);
  }
  if (has('--records')) {
    console.log('\nper record, arm P: set/id · class · fibrillation share · verdict · flagged share · AF windows flagged/scored · non-AF windows flagged/scored');
    for (const r of res.rows.P)
      console.log(
        '  ' +
          (r.set + '/' + r.id).padEnd(14) +
          ' ' +
          (r.recordClass || '—') +
          ' ' +
          f1(r.burdenAf == null ? null : r.burdenAf * 100).padStart(6) +
          ' %  ' +
          String(r.verdict).padEnd(21) +
          f1(r.suspiciousPct).padStart(6) +
          ' %  ' +
          r.classes.AF.flagged +
          '/' +
          r.classes.AF.scored +
          '  ' +
          r.classes.nonAF.flagged +
          '/' +
          r.classes.nonAF.scored
      );
  }
  console.log('\nthe gates of the pre-statement (arm P):');
  for (const g of j.gates)
    console.log(
      '  ' +
        (g.met === true ? '✓' : g.met === false ? '✗' : '?') +
        ' ' +
        g.id +
        ' · ' +
        g.what +
        ' · ' +
        f1(g.value) +
        (g.lower == null ? '' : ' (lower bound ' + f1(g.lower) + ')') +
        ' · needs ' +
        (g.max != null ? 'at most ' + g.max : 'at least ' + g.min + (g.minLower == null ? '' : ', lower bound at least ' + g.minLower))
    );
  console.log('\nstatus: ' + v.status + (v.reason ? ' — ' + v.reason : ''));
  return exitFor(v.status);
}

if (isCliEntry(import.meta.url)) process.exit(main(process.argv.slice(2)));
