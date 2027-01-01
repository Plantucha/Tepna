// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The table of names of OxyDex: which export field holds each number of the page. Page of origin/main 70f2bde3e8.
import fs from 'node:fs';
import { csvRows, dig, look } from '../compare.mjs';
const N = '([-−+]?\\d[\\d,]*(?:\\.\\d+)?|[—–])';
const R = (s, f = '') => new RegExp(s.replaceAll('#N', N), f);
/** CSV "SECTION/label" → the field of the night in the JSON. */
export const CSV_JSON = JSON.parse(fs.readFileSync(new URL('./oxydex-csv.json', import.meta.url)));
const CSV_OF = new Map();
for (const [c, p] of Object.entries(CSV_JSON)) CSV_OF.set(p, [...(CSV_OF.get(p) || []), c]);

/* The generic rows of the full table come from these groups, in this order. `[name on the page, path in the export]`. */
const NM = (k, e = k) => [k, 'newMetrics.' + e],
  RS = (k) => [k, 'research.' + k],
  TOP = (k, e = k) => [k, e];
const GROUPS = [
  RS('spo2Drift'),
  RS('odi2'),
  NM('odiMeanBl', 'odiMeanBaseline'),
  RS('odi1'),
  TOP('spo2Over', 'spo2Overshoot'),
  RS('spo2Ac1'),
  NM('spo2Shape'),
  RS('spo2Pct'),
  RS('condSpo2'),
  NM('t88t85'),
  RS('ct94'),
  RS('slopes'),
  RS('desatAsym'),
  RS('nadirTrend'),
  RS('iei'),
  RS('recovCV'),
  RS('spo2NadirT'),
  TOP('spo2Ceil', 'spo2Ceiling'),
  NM('odri'),
  RS('o2hrEff'),
  RS('hypLoad'),
  NM('hypDose'),
  RS('oxyCrash'),
  TOP('hrFreq', 'hrFreqBands'),
  RS('respRate'),
  TOP('hrAsym', 'hrAsymmetry'),
  TOP('hrQuart', 'hrQuartiles'),
  RS('hrCV'),
  RS('circHR'),
  RS('hrEnt'),
  NM('poincare'),
  NM('rmssdArc'),
  RS('hrNadirT'),
  RS('hrnDip'),
  RS('ssi'),
  RS('dfa'),
  TOP('hrFlat', 'hrFlatlines'),
  NM('spo2HRLag'),
  TOP('spkDecay', 'spikeDecay'),
  TOP('spkUnder', 'spikeUndershoot'),
  TOP('spkRise', 'spikeRiseRate'),
  RS('spk50Rec'),
  RS('pbMet'),
  RS('fft'),
  RS('spo2Ent'),
  RS('patScore'),
  NM('stageProxy'),
  NM('lcsp'),
  RS('recIdx'),
  RS('breathI'),
  RS('rolling'),
  RS('mos'),
  RS('ahiEst'),
  RS('extras'),
  NM('dataGaps'),
  TOP('sbii'),
  TOP('pred3p'),
  TOP('desSev'),
  TOP('ctPrec', 'ctPrecise'),
  RS('tIdx'),
  RS('period'),
  TOP('cross', 'crossSignal'),
  TOP('spo2Adv', 'spo2Advanced'),
  TOP('hrAdv', 'hrAdvanced'),
  TOP('comp', 'composite')
];
const pretty = (k) =>
  String(k)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .replace(/\bSpo2\b/g, 'SpO₂')
    .replace(/\bHr\b/g, 'HR')
    .replace(/\bHrv\b/g, 'HRV')
    .replace(/\bOdi\b/g, 'ODI')
    .replace(/\bAhi\b/g, 'AHI')
    .replace(/\bPb\b/g, 'PB')
    .replace(/\bRmssd\b/g, 'rMSSD')
    .replace(/\bSdnn\b/g, 'SDNN')
    .replace(/\bCv\b/g, 'CV');
const flat = (o) => {
  const out = [];
  for (const [k, v] of Object.entries(o)) {
    if (v == null || v === '') continue;
    if (typeof v === 'object') return JSON.stringify(o);
    out.push(k + ' ' + v);
  }
  return out.length ? out.join(' · ') : '—';
};
const shownText = (v) => {
  if (v == null || typeof v !== 'object') return v;
  const s = Array.isArray(v) ? v.slice(0, 12).join(' / ') : flat(v);
  return s.length > 90 ? s.slice(0, 87) + '…' : s;
};

const minOf = (t) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
let CUR = null; // the exports of the state in work, so a rule can ask which field a repeated name belongs to
const code = (f) => (typeof f === 'string' ? f : f.code);
const hm = (s) => (typeof s === 'string' ? (s.match(/\d\d:\d\d/) || [undefined])[0] : s);
export function exportsOf(files) {
  const top = JSON.parse(files.again || files.json),
    nights = top.nights,
    raw = { ...top };
  delete raw.nights;
  nights.forEach((n, i) => {
    raw['n' + i] = n;
  });
  const blocks = (files.csv || '')
    .split(/^---$/m)
    .filter((b) => /OxyDex Night Summary/.test(b))
    .map((b) => {
      const m = new Map();
      let sec = '';
      for (const r of csvRows(b)) {
        if (r.length === 1) {
          sec = /^OxyDex Night/.test(r[0]) ? '' : r[0].trim();
          continue;
        }
        const k = (/^(FLAGS)$/.test(r[0]) ? '' : sec) + '/' + r[0].trim();
        m.set(k, r.length > 2 && sec !== 'T-INDEX' ? r.slice(1).join(',') : r[1]);
        if (sec === 'T-INDEX') m.set(k + '@2', r[2]);
      }
      return m;
    });
  const also = new Set(),
    X = top.crossNight?.metrics || {},
    on = (d) => nights.findIndex((n) => n.date === d),
    score = nights.filter((n) => n.sleepStability?.score != null);
  const dips = (k) => [...(dig(raw, k + '.desatProfile.events') || [])].sort((a, b) => a.startTMs - b.startTMs),
    hms = (t) => new Date(t).toISOString().slice(11, 19);
  const sp = {
    hm: (p) => {
      also.add('j:' + p);
      return hm(dig(raw, p));
    },
    text: (p) => {
      const v = dig(raw, p);
      const walk = (v, q) => (v && typeof v === 'object' ? (Array.isArray(v) ? walk(v[0], q + '.*') : Object.entries(v).forEach(([k, y]) => walk(y, q + '.' + k))) : also.add('j:' + q));
      walk(v, p);
      return shownText(v);
    },
    flag: (k, f) => ((dig(raw, k + '.flags') || []).map(code).includes(f) ? f : undefined),
    flags: (k) =>
      dig(raw, k + '.flags')
        ?.map(code)
        .join(' | '),
    flagsDot: (k) =>
      dig(raw, k + '.flags')
        ?.map(code)
        .join(' · '),
    nflags: (k) => dig(raw, k + '.flags')?.length,
    or: (a, b) => {
      also.add('j:' + a);
      also.add('j:' + b);
      return dig(raw, a) ?? dig(raw, b);
    },
    left: (p) => {
      const v = dig(raw, p + '.artifactFastFall');
      also.add('j:' + p + '.artifactFastFall');
      return v == null ? v : v + (v === 1 ? ' fall' : ' falls') + ' left out: faster than 1.5 % per second';
    },
    last: (p) => {
      const s = [...nights].sort((a, b) => (a.date < b.date ? 1 : -1));
      const i = nights.indexOf(s.find((n) => dig(n, p) != null) || s[0]);
      also.add('j:n' + i + '.' + p);
      return dig(nights[i], p);
    },
    nth: (i, p) => dig([...nights].sort((a, b) => (a.date < b.date ? -1 : 1))[+i], p),
    days: () => {
      const s = nights.map((n) => Date.parse(n.date)).sort((a, b) => a - b);
      return (s.at(-1) - s[0]) / 864e5;
    },
    slash: (p) => {
      const v = dig(raw, p);
      also.add('j:' + p + '.*');
      return Array.isArray(v) ? v.join('/') : v;
    },
    flagged: (k) => {
      also.add('j:' + k + '.summary.ranked.*.sev');
      return dig(raw, k + '.summary.ranked')?.filter((r) => /^(r|w|bad|warn)$/.test(r.sev)).length;
    },
    evCount: (w) => (top.ganglior_events || []).filter((e) => e.impulse === w).length,
    evAt: (i, p) => {
      also.add('j:ganglior_events.*.' + p);
      const e = [...(top.ganglior_events || [])].sort((a, b) => a.tMs - b.tMs)[+i];
      return e && (p === 'md' ? new Date(e.tMs).toISOString().slice(5, 10) : dig(e, p));
    },
    evRest: () => Math.max(0, (top.ganglior_events || []).length - 40),
    total: (p) => {
      nights.forEach((_, i) => also.add('j:n' + i + '.' + p));
      const v = nights.map((n) => dig(n, p)).filter((x) => x != null);
      return v.length ? Math.round(v.reduce((a, x) => a + x, 0)) : null;
    },
    have: (p) => {
      nights.forEach((_, i) => also.add('j:n' + i + '.' + p));
      return nights.filter((n) => dig(n, p) != null).length;
    },
    len: (p) => {
      const v = dig(raw, p);
      return v == null ? v : v.length;
    },
    sum: (k, a, b) => {
      const v = [dig(raw, k + '.' + a), dig(raw, k + '.' + b)];
      v.forEach((_, i) => also.add('j:' + k + '.' + [a, b][i]));
      return v.includes(undefined) ? undefined : v.includes(null) ? null : v[0] + v[1];
    },
    nights: () => nights.length,
    scored: () => score.length,
    newest: () =>
      nights
        .map((n) => n.date)
        .sort()
        .at(-1),
    date: (k) => dig(raw, k + '.date'),
    md: (k) => dig(raw, k + '.date')?.slice(5),
    hasDate: (d) => (on(d) < 0 ? undefined : d),
    best: (w, p) => {
      const s = [...score].sort((a, b) => b.sleepStability.score - a.sleepStability.score);
      const n = s.at(w === 'best' ? 0 : -1);
      return n && dig(n, p);
    },
    poor: (w) => {
      const n = score.filter((n) => n.sleepStability.score < 50).length;
      return w === 'n' ? n : (100 * n) / score.length;
    },
    delta: (p) => {
      const s = nights.filter((n) => dig(n, p) != null).sort((a, b) => (a.date < b.date ? -1 : 1));
      return s.length < 2 ? null : dig(s.at(-1), p) - dig(s[0], p);
    },
    ends: (p, w) =>
      nights
        .filter((n) => dig(n, p) != null)
        .map((n) => n.date)
        .sort()
        .at(w === 'first' ? 0 : -1),
    edge: (w) =>
      nights
        .map((n) => n.date)
        .sort()
        .at(w === 'first' ? 0 : -1),
    x: (m, p) => dig(X[m] || {}, p),
    median: (p) => {
      const v = nights
          .map((n) => dig(n, p))
          .filter((x) => x != null)
          .sort((a, b) => a - b),
        h = v.length >> 1;
      return v.length ? (v.length % 2 ? v[h] : (v[h - 1] + v[h]) / 2) : null;
    },
    min: (p) => Math.min(...nights.map((n) => dig(n, p)).filter((x) => x != null)),
    max: (p) => Math.max(...nights.map((n) => dig(n, p)).filter((x) => x != null)),
    clock: (p) => {
      const v = dig(raw, p);
      also.add('j:' + p);
      return typeof v === 'string' ? (v.match(/\d\d:\d\d:\d\d/) || [v])[0] : v;
    },
    zcap: (m) => {
      const b = X[m]?.baseline;
      return b && (b.zSaturated ? Math.sign(b.zLatest ?? 0) * 20 || b.zSaturated : 'not at the limit');
    },
    nev: () => (top.ganglior_events || []).length,
    /* The number that a flag carries in its code, for example `SBII_Q5(197.924)`. The page prints the flag in words. */
    inFlag: (k, v) => {
      const from = k === 'all' ? nights.map((_, i) => 'n' + i) : [k]; // the card of a loaded export joins the flags of its nights
      const all = from.flatMap((n) => {
        also.add('j:' + n + '.flags');
        return (dig(raw, n + '.flags') || []).map(code).flatMap((f) => (/\((.*)\)/.exec(f)?.[1] || '').match(/\d[\d.]*/g) || []);
      });
      return all.find((n) => +n === +v.replace(/,/g, ''));
    },
    /* One dip of the list, named by its start time. */
    dip: (k, at, f) => {
      also.add('j:' + k + '.desatProfile.events.*.' + (f === 'at' ? 'startTMs' : f));
      const e = dips(k).find((e) => hms(e.startTMs) === at);
      return e && (f === 'at' ? hms(e.startTMs) : e[f]);
    },
    dipNo: (k, at) => dips(k).findIndex((e) => hms(e.startTMs) === at) + 1 || undefined,
    /* The page rounds a length in hours and minutes down. */
    floorMin: (p) => {
      also.add('j:' + p);
      const v = dig(raw, p);
      return v == null ? v : Math.floor(v / 60);
    },
    lenBin: (k, a, b) => dips(k).filter((e) => e.duration >= +a && e.duration <= +b).length,
    binSum: (k) => {
      also.add('j:' + k + '.spo2Advanced.nadirBins.*');
      return Object.values(dig(raw, k + '.spo2Advanced.nadirBins') || {}).reduce((a, x) => a + x, 0);
    },
    /* A window of 30 minutes, named by its start time. The arc of the pulse uses the same windows. */
    half: (k, at, f) => {
      const i = (dig(raw, k + '.motionProfile.windows') || []).findIndex((w) => Math.abs(minOf(w.start) - minOf(at)) <= 1);
      also.add('j:' + k + (f === 'arc' ? '.newMetrics.rmssdArc.rmssdArcWindows' : '.motionProfile.windows') + '.*');
      return i < 0 ? undefined : f === 'arc' ? dig(raw, k + '.newMetrics.rmssdArc.rmssdArcWindows')[i] : dig(raw, k + '.motionProfile.windows.' + i + '.' + f);
    },
    grp: (p) => {
      also.add('j:' + p);
      return /^Q([1-5])/.exec(dig(raw, p) || '')?.[1];
    },
    ofDay: (d, f) => dig(nights.find((n) => n.date.slice(5) === d) || {}, f)
  };
  const get = (o) => (k) => {
    if (k[0] === '#') {
      const [n, ...a] = k.slice(1).split('|');
      return sp[n](...a);
    }
    return dig(o, k);
  };
  const exp = { j: { get: get(raw), raw, also } };
  if (files.csv)
    exp.c = {
      get: (k) => {
        const i = k.indexOf('|'),
          d = nights[+k.slice(0, i)]?.date,
          b = blocks.find((m) => m.get('/Date') === d);
        return b?.get(k.slice(i + 1));
      },
      blocks
    };
  if (files.again) {
    const o = JSON.parse(files.json),
      was = { ...o };
    delete was.nights;
    o.nights.forEach((n, i) => {
      was['n' + i] = n;
    });
    exp.o = { get: get(was), raw: was, at: o.nights.map((n) => on(n.date)) };
  }
  CUR = { nights, raw, exp, T: null };
  return exp;
}
export const reviewExports = (files) => exportsOf(files);

/** JSON field and each CSV cell that holds it. */
const both = (k, p) => ['j:n' + k + '.' + p, ...(CUR.exp.c ? (CSV_OF.get(p) || []).map((c) => 'c:' + k + '|' + c) : [])];
const CSV_MORE = {
  'RECORDING/Coverage': ['coverage.kind'],
  'RECORDING/Recorded (min)': ['coverage.recordedSec', 1 / 60, 0],
  'RECORDING/Span (min)': ['coverage.spanSec', 1 / 60, 0],
  'HR PROFILE/HR Covered Rows': ['hrProfile.hrCoveredN'],
  'HR PROFILE/HR Span Rows': ['hrProfile.hrSpanN'],
  'SIGNAL PROCESSING/FFT Covered Samples': ['research.fft.coveredN'],
  'SIGNAL PROCESSING/FFT Span Samples': ['research.fft.spanN'],
  'SIGNAL PROCESSING/FFT Longest Absent Run (samples)': ['research.fft.absentRunMaxN'],
  'SIGNAL PROCESSING/FFT Refused': ['research.fft.reason']
};
const SPECIAL = (k) => [
  ['c:' + k + '|RECORDING/Recorded Segments', 'j:#len|n' + k + '.coverage.segments'],
  ['c:' + k + '|DESATURATION INDEX/ODI-4 note', 'j:#left|n' + k + '.odi4'],
  ['c:' + k + '|DESATURATION INDEX/ODI-3 note', 'j:#left|n' + k + '.odi3'],
  ['c:' + k + '|COMPOSITE INDICES/BI Label', 'j:#or|n' + k + '.research.breathI.biLabel|n' + k + '.research.breathI.biReason'],
  ['c:' + k + '|/FLAGS', 'j:#flags|n' + k],
  ['c:' + k + '|ROLLING WINDOW METRICS/Intra-Night NSI (E/M/L)', 'j:#slash|n' + k + '.research.rolling.intraNightNSI'],
  ['c:' + k + '|SPO2 ADVANCED/Nadir <88%', 'j:#sum|n' + k + '|spo2Advanced.nadirBins.b85_87|spo2Advanced.nadirBins.below85']
];
export const pairs = (exp) => {
  if (!exp.c) return [];
  const out = [];
  exp.c.blocks.forEach((b) => {
    const k = CUR.nights.findIndex((n) => n.date === b.get('/Date'));
    if (k < 0) return;
    for (const c of b.keys()) {
      if (c === '/Source' || c === 'T-INDEX/Threshold' || c.endsWith('@2')) continue;
      const t = c.match(/^T-INDEX\/T(\d+)$/);
      if (t) {
        out.push(['c:' + k + '|' + c, 'j:n' + k + '.research.tIdx.' + t[1] + '.pct'], ['c:' + k + '|' + c + '@2', 'j:n' + k + '.research.tIdx.' + t[1] + '.secs']);
        continue;
      }
      const s = SPECIAL(k).find((x) => x[0] === 'c:' + k + '|' + c);
      const w = CSV_MORE[c];
      out.push(
        s || (w && ['c:' + k + '|' + c, 'j:n' + k + '.' + w[0], w[1] ?? 1, undefined, w[2]]) || ['c:' + k + '|' + c, CSV_JSON[c] ? 'j:n' + k + '.' + CSV_JSON[c] : 'j:n' + k + '.#no field for ' + c]
      );
    }
  });
  return out;
};
/** A loaded export against the export that the page writes after the load: each number of the night. */
export const reviewPairs = (exp) => {
  const out = [];
  const walk = (v, p) => {
    if (Array.isArray(v)) {
      v.forEach((x, i) => walk(x, p + '.' + i));
      return;
    }
    if (v && typeof v === 'object') {
      for (const k in v) walk(v[k], p ? p + '.' + k : k);
      return;
    }
    if (typeof v === 'number' || v === null) out.push(['o:' + p, 'j:' + p.replace(/^n(\d+)\b/, (m, i) => 'n' + exp.o.at[+i])]);
  };
  exp.o.at.forEach((_, i) => walk(exp.o.raw['n' + i], 'n' + i));
  walk(exp.o.raw.crossNight ?? null, 'crossNight');
  return [...out, ...pairs(exp)];
};

// ── which night a text belongs to ──
function places(T) {
  if (CUR.T === T) return CUR.P;
  const P = new Map();
  let row = -1,
    rail = -1;
  /* The page shows one night at a time, and its head names the date. */
  const one = Math.max(
    0,
    CUR.nights.findIndex((n) => T.some((x) => /#ovNight\b/.test(x.at) && x.t === n.date))
  );
  for (const x of T) {
    const own = x.own || '';
    const d = own.match(/^(?:det|oxStageNet)(\d+)$/);
    if (/nr-date-v22/.test(x.at)) row++;
    if (/njr-date/.test(x.at)) rail++;
    const k = d ? +d[1] : /\.nr-|chip/.test(x.at) && row >= 0 ? row : /njr/.test(x.at) ? rail : one;
    const o = { k };
    P.set(x, o);
  }
  CUR.T = T;
  CUR.P = P;
  genericRows(T, P);
  return P;
}
const night = (x, T) => places(T).get(x).k;
/* A repeated name of the full table (for example "N Measured") takes the next field with that name, in the order of the groups. */
function genericRows(T, P) {
  const list = CUR.nights.map((n) =>
    GROUPS.flatMap(([g, q]) => {
      const e = q.split('.').at(-1),
        p = [q, e, 'newMetrics.' + e, 'research.' + e].find((c) => dig(n, c) != null) || q,
        o = dig(n, p);
      return o && typeof o === 'object' ? Object.keys(o).map((f) => ({ name: pretty(f), path: p + '.' + f, v: o[f], g })) : [];
    }).filter((r) => r.v != null && r.v !== '' && !(r.path === 'research.ahiEst.ahiODI4') && /\d|^[—–]$/.test(String(shownText(r.v))))
  );
  const at = CUR.nights.map(() => 0);
  for (const x of T) {
    if (!/fmt-v$/.test(x.at) || CUR_ROWS[x.row]) continue;
    const o = P.get(x),
      l = list[o.k] || [];
    const i = l.findIndex((r, i) => i >= at[o.k] && r.name === x.row);
    if (i < 0) {
      o.path = '#no field for ' + x.row;
      continue;
    }
    at[o.k] = i + 1;
    o.path = l[i].path;
    o.obj = typeof l[i].v === 'object';
  }
}
const n1 = (p, m) => (x, _, T) => (typeof p === 'function' ? p(night(x, T)) : both(night(x, T), p).map((r) => (m ? r + '*' + m : r)));
/** Several capture groups, one path for each. A path with a `*factor~digits` end goes only to the JSON. */
const each =
  (...ps) =>
  (x, _, T, g) => {
    const k = night(x, T),
      p = ps[g - 1];
    if (typeof p === 'function') return p(k);
    return /\*/.test(p) ? ['j:n' + k + '.' + p] : both(k, p);
  };
const fl = (k, p) => ['j:#hm|n' + k + '.' + p];

// ── the first rows of the full table ──
const CUR_ROWS = {
  Source: (k) => ['c:' + k + '|/Source'],
  Date: 'date',
  Duration: 'stats.durationMin',
  Start: 'stats.start',
  End: 'stats.end',
  'Sample rate': 'stats.sampleRateHz',
  'Mean SpO₂': 'stats.meanSpo2',
  'Min SpO₂': 'stats.minSpo2',
  'Max SpO₂': 'stats.maxSpo2',
  'SpO₂ Std Dev': 'stats.spo2Std',
  'T95 (time <95%)': 'stats.t95pct',
  'T90 (time <90%)': 'stats.t90pct',
  'ODI-4': 'odi4.rate',
  'ODI-3': 'odi3.rate',
  'Hypoxic burden': 'hypoxicBurden.total',
  'Hypoxic burden rate': 'hypoxicBurden.rate',
  'Mean HR': 'stats.meanHr',
  'Min HR': 'stats.minHr',
  'Max HR': 'stats.maxHr',
  'HR floor (p5)': 'hrv.hrFloor',
  'HR-Var proxy': 'hrv.hrSdnn',
  'RSA proxy': 'hrv.rsaProxy',
  'HR spikes': 'hr_spikes.count',
  'Oscillation windows': 'oscillations.episodeCount',
  'Total crossings': 'oscillations.totalCrossings',
  Motion: 'stats.motionPct',
  'Arousal index': 'motionProfile.arousalIndex',
  'Sleep efficiency': 'sleepQuality.sleepEff',
  'Sleep stability': 'sleepStability.score',
  'Recovery readiness': 'newMetrics.karv.readiness',
  'VO₂max estimate': 'newMetrics.vo2est.vo2est',
  'Active flags': (k) => ['j:#flagsDot|n' + k]
};

// ── tiles, chips and cards: the label of the page and the field ──
const S = 'stats.',
  V = 'spo2Advanced.',
  D = 'desatProfile.',
  H = 'hrProfile.',
  A = 'research.sleepArch.';
const TILE = [
  [/^Date/, 'date'],
  [/^Duration/, S + 'durationMin'],
  [/^(Mean SpO₂|SpO₂ \||SpO₂$|Mean SpO2)/, S + 'meanSpo2'],
  [/^(Min (SpO₂|O₂)|SpO₂ Nadir)/, S + 'minSpo2'],
  [/^T95/, S + 't95pct'],
  [/^(T90|T<90)/, S + 't90pct'],
  [/^ODI-4/, 'odi4.rate'],
  [/^ODI-3/, 'odi3.rate'],
  [/^ODI-1/, 'research.odi1.odi1Rate'],
  [/^T88/, 'newMetrics.t88t85.t88Min'],
  [/^HD94/, 'newMetrics.hypDose.hd94PerHr'],
  [/^ODRI/, 'newMetrics.odri.odri'],
  [/^SpO₂ Skew/, 'newMetrics.spo2Shape.spo2Skew'],
  [/^(Hypoxic Burden|Burden Rate)/i, 'hypoxicBurden.rate'],
  [/^Total Burden/, 'hypoxicBurden.total'],
  [/^SBII Quintile/, 'sbii.sbiiQ'],
  [/^SBII/, 'sbii.sbii'],
  [/^pRED Quintile/, 'pred3p.pred3pQ'],
  [/^pRED/, 'pred3p.pred3p'],
  [/^DesSev/, 'desSev.desSev'],
  [/^Mean HR PB/, 'hrAdvanced.meanHRpb'],
  [/^Mean HR Rest/, 'hrAdvanced.meanHRnonPb'],
  [/^Mean HR/, S + 'meanHr'],
  [/^Min HR/, S + 'minHr'],
  [/^Max HR/, S + 'maxHr'],
  [/^HR Spikes/, 'hr_spikes.count'],
  [/^RMSSD/, 'hrAdvanced.rmssd'],
  [/^HR-Var/, 'hrv.hrSdnn'],
  [/^HR Floor/, 'hrv.hrFloor'],
  [/^(HR Slope|HRsl)/, 'hrv.hrSlope'],
  [/^pNN3/, 'hrv.pnn3'],
  [/^RSA proxy/, 'hrv.rsaProxy'],
  [/^(Noc\. Dip|Noct HR Dip)/, 'research.hrnDip.hrnDip'],
  [/^SD1\/SD2/, 'newMetrics.poincare.sd1sd2Ratio'],
  [/^SD1/, 'newMetrics.poincare.sd1'],
  [/^Readiness/, 'newMetrics.karv.readiness'],
  [/^MAF HR/, 'newMetrics.karv.mafHR'],
  [/^SOL/, A + 'solMin'],
  [/^WASO %/, 'sleepQuality.wasoPct'],
  [/^WASO Win/, 'sleepQuality.wasoWindows'],
  [/^WASO/, A + 'wasoMin'],
  [/^Pos Shifts/, 'sleepQuality.posShifts'],
  [/^Ultradian/, A + 'ultradianCycles'],
  [/^HR Valleys/, A + 'ultradianValleys'],
  [/^(Sleep Eff|SleepEff)/, 'sleepQuality.sleepEff'],
  [/^Motion/, S + 'motionPct'],
  [/^Longest still/, 'newMetrics.lcsp.lcspMin'],
  [/^REM/, 'newMetrics.stageProxy.remProxyMin'],
  [/^Deep/, 'newMetrics.stageProxy.nremDeepMin'],
  [/^(Osc Windows|Flagged Windows)/, 'oscillations.episodeCount'],
  [/^Peak Crossings/, 'oscillations.peakCrossings'],
  [/^HR Rest/, 'newMetrics.vo2est.hrRest'],
  [/^HR Max/, 'newMetrics.vo2est.hrMax'],
  [/^AHI/, 'research.ahiEst.ahiLapatA2a'],
  [/^AAI/, 'crossSignal.autoArousalIdx'],
  [/^CRC Index/, 'crossSignal.crcIdx'],
  [/^PB Diverge/, 'crossSignal.divergeCount'],
  [/^Diverge %/, 'crossSignal.divergePct'],
  [/^(Recovery Idx|RecIdx)/, 'research.recIdx.recoveryIndex'],
  [/^CT<94/, 'research.ct94.ct94Pct'],
  [/^NSI/, 'composite.nsi'],
  [/^(SFI|Frag Index)/, 'composite.sfi'],
  [/^Coupling/, 'composite.couplingScore'],
  [/^WtDSI/, V + 'wtdsi'],
  [/^Cheyne/, 'research.patScore.csLabel'],
  [/^DFA/, 'research.dfa.alpha1'],
  [/^SSI/, 'research.ssi.ssi'],
  [/^CDI/, 'research.rolling.cdi'],
  [/^HypLoad/, 'research.hypLoad.hypoxicLoad'],
  [/^OxyCrash/, 'research.oxyCrash.oxyCrashRate'],
  [/^Δ-Index/, D + 'deltaIndex'],
  [/^SpO₂ CoV/, D + 'spo2CoV'],
  [/^AUC-90/, D + 'auc90Rate'],
  [/^Dip-3/, D + 'dip3Rate'],
  [/^Nadir Count/, D + 'nadir.count'],
  [/^Nadir Depth/, D + 'nadir.meanDepth'],
  [/^Nadir Recov/, D + 'nadir.meanRecovery'],
  [/^Pulse, end minus/, H + 'circadianScore'],
  [/^Decel Cap/, H + 'decCapacity'],
  [/^ApEn/, H + 'apEn'],
  [/^Bradycardia/, H + 'bradyCount'],
  [/^Tachycardia/, H + 'tachyCount'],
  [/^SpO₂ IQR/, V + 'spo2IQR'],
  [/^Cond Mean/, V + 'condMeanBelow94'],
  [/^Cond %/, V + 'condPctBelow94'],
  [/^Nadir >91/, V + 'nadirBins.above91'],
  [/^Nadir 90-91/, V + 'nadirBins.b90_91'],
  [/^Nadir 88-89/, V + 'nadirBins.b88_89'],
  [/^HR IQR/, 'hrAdvanced.hrIQR'],
  [/^PB HR Δ/, 'hrAdvanced.hrPbContrast'],
  [/^Restless/, 'motionProfile.restlessWindows'],
  [/^Arousal Index/, 'motionProfile.arousalIndex'],
  [/^CT<(\d\d)/, (b) => 'ctPrecise.ct' + b[1] + 'm']
];
const XT = 'Best Night|Worst Night|Stability R|Trend|NSI Mean|SpO2 Night CV|PB Trend|Poor Nights|ODI-4 Δ|SOL Trend|[^|]* z( |$)';
const BOXV = /(\.m-val|\.nr-kpi-val|nr-advanced>\.nr-chip|chip-overflow>\.nr-chip|cv-neutral|text-\w+|\.ss-val|opc-kpi-v|val-null)$/;
const tileTo = (x, m, T) => {
  const k = night(x, T);
  for (const [re, p] of TILE) {
    const b = x.box.match(re);
    if (b) return both(k, typeof p === 'function' ? p(b) : p);
  }
  return ['j:n' + k + '.#no name for ' + x.box.slice(0, 30)];
};
const ZL = (x) => ZX[Object.keys(ZX).find((l) => x.before.endsWith(l))],
  trendRef = (x) => ['j:#x|' + ZL(x) + '|central.mean'],
  trendCard = (x, T) => T.slice(0, T.indexOf(x)).some((y) => /k-val$/.test(y.at) && /(\/100| of 4)$/.test(y.t));
const CHART = [
  ['Mean SpO₂ %', 'stats.meanSpo2'],
  ['T95%', 'stats.t95pct'],
  ['Min SpO₂ %', 'stats.minSpo2'],
  ['ODI-4 Rate', 'odi4.rate'],
  ['HR-Var', 'hrv.hrSdnn'],
  ['pNN3', 'hrv.pnn3'],
  ['HR Floor', 'hrv.hrFloor'],
  ['HR Slope', 'hrv.hrSlope'],
  ['Hypoxic Burden', 'hypoxicBurden.rate'],
  ['Sleep Stability', 'sleepStability.score'],
  ['Readiness', 'newMetrics.karv.readiness'],
  ['Δ-Index', 'desatProfile.deltaIndex'],
  ['Autonomic Arousal', 'crossSignal.autoArousalIdx'],
  ['Sleep Efficiency', 'sleepQuality.sleepEff'],
  ['WtDSI', 'spo2Advanced.wtdsi'],
  ['Nocturnal Stress', 'composite.nsi'],
  ['RMSSD', 'hrAdvanced.rmssd'],
  ['Sleep Frag', 'composite.sfi'],
  ['SBII', 'sbii.sbii'],
  ['pRED', 'pred3p.pred3p'],
  ['DesSev', 'desSev.desSev']
];
/** A chart prints its scale, then its dates, then its values: true for a text that stands after the dates of its own chart. */
const afterDate = (x, T) => {
  let i = T.indexOf(x);
  while (i > 0 && T[i].box === x.box && !/^\d\d-\d\d$/.test(T[i].t)) i--;
  return T[i].box === x.box && T[i] !== x && /^\d\d-\d\d$/.test(T[i].t);
};
const CHART_RE = new RegExp('^(' + CHART.map(([l]) => l).join('|') + ')');
const evNo = (x, T) => {
  const i = T.indexOf(x);
  return T.slice(0, i + 1).filter((y) => /ocl-tlrow>\.tl-t$/.test(y.at)).length - 1;
};
const known = new RegExp('^(?!' + XT + ')(' + TILE.map(([r]) => r.source.replace(/^\^/, '').replace(/\((?!\?)/g, '(?:')).join('|') + ')', 'i');
const ZX = { 'ODI-4': 'odi4', 'Mean SpO₂': 'meanSpo2', T90: 't90', NSI: 'nsi', 'Sleep Eff': 'sleepEff', 'Mean HR': 'meanHr', PB: 'pbIndex' };
const zOf = (x) => ZX[x.box.split(' z')[0]];
const RDY = { 'HRV (RMSSD)': 'rmssd', 'SpO₂ / Hypoxia': 'spo2', 'Sleep Arch.': 'sleep', 'HR Floor': 'hrFloor', 'Nocturnal Dip': 'hrSlope' },
  SLC = { 'SpO₂ Stability': 'spo2Stab', 'PB Windows': 'pb', 'Hypoxic Burden': 'hypoxicBurden', 'T95%': 't95', Motion: 'motion', 'HR Floor': 'hrFloor' };
const endKey = (x, o) => Object.keys(o).find((k) => String(x.before).endsWith(k.slice(-14)));

// ── the page of one night: tiles, charts and the list of dips ──
const N0 = 'desatProfile.nadir.';
/* [label of the tile, field, rules for the small text below it] */
const NEW = [
  ['Oxygen dips of 4 % (ODI-4)', 'odi4.rate', [['^#N dips?', 'odi4.count']]],
  ['Oxygen dips of 3 % (ODI-3)', 'odi3.rate', [['^#N dips?', 'odi3.count']]],
  ['Mean oxygen', S + 'meanSpo2', [['^standard deviation #N', S + 'spo2Std']]],
  ['Lowest oxygen', S + 'minSpo2', [['^highest #N %', S + 'maxSpo2']]],
  ['Time below 90 %', S + 't90pct', [['^#N min of (\\d+ h \\d+ min) with a value', 'ctPrecise.ct90m', '#floor:stats.spo2MeasuredSec']]],
  ['Mean pulse', S + 'meanHr', [['^#N h with a pulse value', H + 'hrCoveredN*' + 1 / 3600]]],
  ['Time below 88 %', 'ctPrecise.ct88m', [['^#N s$', 'ctPrecise.ct88s']]],
  ['Hypoxic burden rate', 'hypoxicBurden.rate'],
  ['Lowest steady pulse', 'hrv.hrFloor'],
  ['Movement', S + 'motionPct'],
  ['Delta index', D + 'deltaIndex'],
  ['AUC-90 rate', D + 'auc90Rate'],
  ['Nadir depth', N0 + 'meanDepth', [[', #N dips$', N0 + 'count']]],
  ['Nadir recovery', N0 + 'meanRecovery', [['· #N of #N dips recovered', N0 + 'recoveredCount', N0 + 'count']]],
  ['Total burden', 'hypoxicBurden.total'],
  ['SBII', 'sbii.sbii', [['^group #N of', '#sbii.sbiiQ']]],
  ['pRED-3p', 'pred3p.pred3p', [['^group #N of', '#pred3p.pred3pQ']]],
  ['Mean HR rest', 'hrAdvanced.meanHRnonPb'],
  ['HR slope', 'hrv.hrSlope'],
  ['CRC index', 'crossSignal.crcIdx'],
  ['WASO windows', 'sleepQuality.wasoWindows'],
  ['Ultradian cycles', A + 'ultradianCycles'],
  ['HR valleys', A + 'ultradianValleys'],
  ['Position shifts', 'sleepQuality.posShifts'],
  ['Restless windows', 'motionProfile.restlessWindows', [['^of #N windows', 'motionProfile.totalWindows']]],
  ['Arousal index', 'motionProfile.arousalIndex'],
  ['Frag index', 'composite.sfi'],
  ['RMSSD proxy', 'hrAdvanced.rmssd'],
  // the page Signal Quality
  [
    'Rows left out',
    'rowsDropped.total',
    [['^short #N · not readable #N · out of range #N · bad time #N', 'rowsDropped.short', 'rowsDropped.unreadable', 'rowsDropped.outOfRange', 'rowsDropped.stamp']]
  ],
  ['Clock steps', 'clockSeamScan.seams', [['^#N not settled', 'clockSeamScan.unsettled']]],
  ['Longest run of one oxygen value', S + 'spo2RunLongestSec'],
  ['Time below 90 % while moving', S + 'motionOverlap.below90MovingPct', [['^#N of #N rows', S + 'motionOverlap.below90MovingN', S + 'motionOverlap.below90N']]]
];
const newOf = (x) => NEW.find(([l]) => x.box.startsWith(l + ' |'));
const newTo = (x, m, T) => {
  const n = newOf(x);
  return n ? both(night(x, T), n[1]) : tileTo(x, m, T);
};
const newSub = (f) => (x, m, T, g) => {
  const q = f[g - 1],
    k = night(x, T);
  return q.startsWith('#floor:') ? ['j:#floorMin|n' + k + '.' + q.slice(7)] : q[0] === '#' ? ['j:#grp|n' + k + '.' + q.slice(1)] : each(...f)(x, m, T, g);
};
const boxOf = (l) => new RegExp('^' + l.replace(/[()]/g, '\\$&') + ' \\|');
const dipAt = (T) => (T.find((y) => /#oxDip(?!s)/.test(y.at) && /^\d\d:\d\d:\d\d$/.test(y.t)) || {}).t;
const dipRow = (f) => (x, m, T) => ['j:#dip|n' + night(x, T) + '|' + x.row + '|' + f];
const BIN = { '> 91': 'above91', '90–91': 'b90_91', '88–89': 'b88_89', '85–87': 'b85_87', '< 85': 'below85' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** The night of one row of the hour table. The row shows `Wed 13 May`, and no night of this input shares a day of the year. */
const hourNight = (x) => {
  const [, d, m] = x.row.split(' ');
  return CUR.nights.findIndex((n) => n.date.slice(5) === String(MONTHS.indexOf(m) + 1).padStart(2, '0') + '-' + d.padStart(2, '0'));
};
const lookRules = [
  // ── the signals around each dip ──
  { at: /#oxArounddiv>\.da-(say|around>\.da-row>\.da-name>p)>b$/, t: /^(.+)$/, none: 'result of the chart of the dips, which no export holds' },
  { at: /#oxArounddiv>\.da-say$/, t: /^(.+)$/, none: 'result of the chart of the dips, which no export holds' },
  { at: /#oxArounddiv>\.da-legend>span$/, t: R('(?<=^one dip .*, of )#N\\)$'), to: n1('odi4.count') },
  { at: /#oxArounddiv>\.da-legend>span$/, t: R('^one dip \\(oxygen #N, pulse #N,'), none: 'count of the dips that have a line in the chart' },
  { at: /#oxArounddiv>\.da-around>\.da-row>\.da-plot>\.da-(ticks|secs)>span$/, skip: 'scale of a chart' },
  { at: /#oxArounddiv>/, skip: 'title or method of a chart' },
  // ── the dips of each hour by night ──
  { at: /#oxHoursdiv>.*\.da-total>b$/, t: R('^#N$'), to: (x) => both(hourNight(x), 'odi4.rate') },
  { at: /\.da-table>tbody>.*\.da-(part>span|part>span>small|q\d|no)$/, t: R('^#N(?:\\s*min)?$'), none: 'count of the dips in one hour of the clock, or its minutes of signal' },
  { at: /#oxHoursdiv>.*thead>tr>/, skip: 'scale of a chart' },
  { at: /#oxHoursdiv>.*tbody>.*tr>th$|#oxHoursdiv>.*\.da-now>th$/, skip: 'name of a row, or its method' },
  { at: /#oxHoursdiv>/, skip: 'title or method of a chart' },
  { at: /#ovNight\b/, t: /^(\d{4}-\d\d-\d\d)$/, to: n1('date') },
  { at: /#ovRange/, t: /^(\d\d:\d\d) – (\d\d:\d\d)/, to: (x, m, T, g) => fl(night(x, T), g === 1 ? 'stats.start' : 'stats.end') },
  { at: /#ov(Range|Cover)/, t: R('#N h(?:\\)$| from start)'), to: n1('stats.durationMin*' + 1 / 60) },
  { at: /#ovCover/, t: R('end, #N s with'), to: n1('ctPrecise.ctAbsentSec') },
  { at: /#ovCover/, t: R('end, #N min with'), to: n1('ctPrecise.ctAbsentSec*' + 1 / 60) },
  { at: /#ovNights/, t: R('^#N nights?'), to: ['j:#nights'] },
  { at: /#ovNights/, t: /(\d{4}-\d\d-\d\d) to (\d{4}-\d\d-\d\d)$/, to: ['j:#edge|first', 'j:#edge|last'] },
  {
    at: /#oxNightselect.*option$/,
    t: /^(\d{4}-\d\d-\d\d)(?: (\d\d:\d\d))?$/,
    to: (x, m, T, g) => {
      const k = T.filter((y) => y.at === x.at).indexOf(x);
      return g === 1 ? ['j:n' + k + '.date'] : fl(k, 'stats.start');
    }
  },
  ...NEW.flatMap(([l, , sub]) => (sub || []).map(([t, ...f]) => ({ id: 'tile text', at: /\.ov-ts$/, box: boxOf(l), t: R(t), to: newSub(f) }))),
  { at: /\.ov-tv$/, box: /^HR range/, t: R('^#N–#N$'), to: each('stats.minHr', 'stats.maxHr') },
  { at: /\.ov-tv$/, box: /^Time with no oxygen value .*\| s \|/, t: R('^#N$'), to: n1('ctPrecise.ctAbsentSec') },
  { at: /\.ov-tv$/, box: /^Time with no oxygen value .*\| min \|/, t: R('^#N$'), to: n1('ctPrecise.ctAbsentSec*' + 1 / 60) },
  {
    at: /\.ov-(tv|ts)$/,
    box: /^(Time with no oxygen value|Absent rows|Pulse gaps|Time between two rows|Flat pulse runs|Oxygen runs at the ceiling|Start left out) \|/,
    t: R('#N'),
    none: 'fact about the rows of the file'
  },
  { id: 'new tile', at: /\.ov-tv$/, t: R('^#N$'), to: newTo },
  { at: /\.ov-tv>small$/, skip: 'highest value of a score' },
  { at: /\.ov-tl$/, skip: 'name of a value' },
  { at: /\.ov-ts$/, skip: 'limit, window or method of a value' },
  // the words of a flag, on a tile, on the card of a loaded export and in the full table
  ...[{ at: /(\.fpill|ocl-flag|nr-chip>\.chip-label)$/ }, { at: /\.fmt-v$/, row: /^Active flags/ }].flatMap((q) => [
    {
      ...q,
      t: /pRED-3p|\b(?:group \d of 5|limits? in the app: [^)]*\)|[\d.]+ or more dips[^·]*|[\d.]+ to [\d.]+ dips[^·]*|More than [^·]*|Lowest oxygen [\d.]+ % or less|of [\d.]+ %|4 % dips|of \d+(?= \()|steps of [\d.]+ bpm)/,
      skip: 'limit or name of a flag'
    },
    { ...q, t: R('(?<=Lowest oxygen is |A value of |SBII |pRED-3p |: |score )#N'), to: (x, m, T) => ['j:#inFlag|' + (/ocl-flag$/.test(x.at) ? 'all' : 'n' + night(x, T)) + '|' + m[1]] }
  ]),
  { at: /\.fmt-v$/, row: /^Active flags/, skip: 'words of the flags' },
  // the first flagged numbers repeat a tile
  {
    at: /#oxNightSum.*\.ox-line>b$/,
    t: R('^#N'),
    to: (x, m, T) => {
      const l = T[T.indexOf(x) - 1]?.t || '',
        q = TILE.find(([re]) => re.test(String(x.before || l)));
      return q ? both(night(x, T), typeof q[1] === 'function' ? q[1](String(x.before).match(q[0])) : q[1]) : ['j:#no name for ' + x.before];
    }
  },
  { at: /#oxNightSum.*\.ox-line>span$/, skip: 'name of a value' },
  // the selected dip and the list of dips
  { at: /#oxDip(?!s).*b$/, t: /^(\d\d:\d\d:\d\d)$/, to: (x, m, T) => ['j:#dip|n' + night(x, T) + '|' + m[1] + '|at'] },
  { at: /#oxDip(?!s).*b$/, t: R('^#N s'), to: (x, m, T) => ['j:#dip|n' + night(x, T) + '|' + dipAt(T) + '|duration'] },
  { at: /#oxDip(?!s).*b$/, idle: 'no made-up night has a dip with an absent second', t: R(', #N s absent'), to: (x, m, T) => ['j:#dip|n' + night(x, T) + '|' + dipAt(T) + '|missingSec'] },
  { at: /#oxDip(?!s).*b$/, before: 'Lowest oxygen', t: R('^#N %'), to: (x, m, T) => ['j:#dip|n' + night(x, T) + '|' + dipAt(T) + '|nadir'] },
  { at: /#oxDip(?!s).*b$/, before: 'Depth', t: R('^#N %'), to: (x, m, T) => ['j:#dip|n' + night(x, T) + '|' + dipAt(T) + '|depth'] },
  { at: /#oxDip(?!s).*b$/, t: R('^#N of #N$'), to: (x, m, T, g) => (g === 1 ? ['j:#dipNo|n' + night(x, T) + '|' + dipAt(T)] : ['j:#len|n' + night(x, T) + '.desatProfile.events']) },
  { at: /#oxDipstbody.*td$/, col: 0, t: /^(\d\d:\d\d:\d\d)$/, to: (x, m, T) => ['j:#dip|n' + night(x, T) + '|' + m[1] + '|at'] },
  { at: /#oxDipstbody.*td$/, idle: 'no made-up night has a dip with an absent second', t: R('\\(#N s absent\\)'), to: dipRow('missingSec') },
  ...['duration', 'nadir', 'depth', 'recovery'].map((f, i) => ({ at: /#oxDipstbody.*td$/, col: i + 1, t: R('^#N'), to: dipRow(f) })),
  { at: /#oxDipsN/, t: R('^(?:\\d+) of #N dips'), to: n1((k) => ['j:#len|n' + k + '.desatProfile.events']) },
  { at: /#oxDipsN/, t: R('^#N of'), none: 'count of the rows that the list shows now' },
  // charts
  {
    at: /#oxLen.*title$/,
    t: R('^(?:\\d+)–(?:\\d+): #N$'),
    to: (x, m, T) => [
      'j:#lenBin|n' +
        night(x, T) +
        '|' +
        x.t
          .match(/^(\d+)–(\d+)/)
          .slice(1)
          .join('|')
    ]
  },
  { at: /#oxBin.*title$/, t: R('(?<=: )#N$'), to: (x, m, T) => ['j:n' + night(x, T) + '.spo2Advanced.nadirBins.' + BIN[x.t.split(':')[0]]] },
  { at: /#oxLim.*title$/, t: R('(?<=: )#N min$'), to: (x, m, T) => ['j:n' + night(x, T) + '.research.tIdx.' + x.t.match(/\d+/)[0] + '.secs*' + 1 / 60] },
  { at: /#ox(Len|Bin|Lim).*\.val$/, t: R('^#N(?: min| %)?$'), none: 'the title of the same bar gives this number, and it is compared' },
  { at: /#ox(Len|Bin|Lim).*title$/, skip: 'range of a bar' },
  { at: /#oxOxyCards.*tl-foot$/, t: R('^#N dips\\. This chart'), to: n1((k) => ['j:#binSum|n' + k]) },
  { at: /#oxQuart.*title$/, t: R('(?<=: )#N$'), to: (x, m, T) => ['j:n' + night(x, T) + '.newMetrics.hrQuartiles.hrQ' + x.t[1]] },
  { at: /#oxQuart.*title$/, skip: 'start time of a quarter' },
  { at: /#oxQuart.*\.val$/, t: R('^#N$'), to: (x, m, T) => ['j:n' + night(x, T) + '.newMetrics.hrQuartiles.hrQ' + (T.filter((y) => y.at === x.at).indexOf(x) + 1)] },
  { at: /#oxArc.*title$/, t: R('^(?:\\d\\d:\\d\\d): #N$'), to: (x, m, T) => ['j:#half|n' + night(x, T) + '|' + x.t.slice(0, 5) + '|arc'] },
  { at: /#oxHalf.*title$/, t: R('^(?:\\d\\d:\\d\\d): #N %$'), to: (x, m, T) => ['j:#half|n' + night(x, T) + '|' + x.t.slice(0, 5) + '|motionPct'] },
  { at: /#ox(Arc|Half).*title$/, skip: 'start time of a window' },
  { at: /#oxTrend.*title$/, t: R('^(?:\\d\\d-\\d\\d): #N$'), to: (x) => ['j:#ofDay|' + x.t.slice(0, 5) + '|odi4.rate'] },
  { at: /#oxTrend.*title$/, skip: 'date of a bar' },
  { at: /#oxRate.*title$/, t: R('(?<=: )#N min$'), none: 'minutes at each pulse rate' },
  { at: /#oxRate.*title$/, skip: 'rate of a bar' },
  { at: /#oxCov.*title$/, t: R('(?<=: )#N %$'), none: 'share of the rows with a value in each 30 minutes' },
  { at: /#oxCov.*title$/, skip: 'start time of a window' },
  { at: /#oxt/, skip: 'scale of the time line, or the value of one second' },
  { at: /#oxTl.*\.tl-(b|foot>span)$/, skip: 'control or method of the time line' },
  { at: /#(oxOld|oxNightCards|oxOxyCards|oxPulseCards|oxQualCards).*(tl-foot|card-h)$/, skip: 'title or method of a chart' },
  { at: /#oxOld-oxygen.*\.metric$/, skip: 'method, limit or advice' }
];

export const rules = [
  ...lookRules,
  // ── the full table ──
  {
    id: 'table',
    at: /\.fmt-v$/,
    t: /^(.+)$/,
    to: (x, m, T) => {
      const k = night(x, T),
        c = CUR_ROWS[x.row];
      if (c) return typeof c === 'function' ? c(k) : both(k, c);
      const o = places(T).get(x);
      return o.obj ? ['j:#text|n' + k + '.' + o.path] : both(k, o.path);
    }
  },
  { at: /\.fmt-note$/, row: /^ODI-([34])$/, t: R('^#N events'), to: (x, m, T) => both(night(x, T), 'odi' + x.row.at(-1) + '.count') },
  { at: /\.fmt-note$/, row: /^Recovery/, t: R('SpO₂ #N of 25'), to: n1('newMetrics.karv.scores.spo2') },
  { at: /(oxy-fulltable|table-wrap|tr)>?.*(\.fmt-m|\.fmt-note|\.fmt-sec>td)$/, skip: 'name of a row, or its method' },
  { at: /(tr>td|td>span|tr>th)$/, skip: 'unit, reference range or status' },
  // ── counts of falls that are left out ──
  { t: /left out: faster than [\d.]+ % per second/, skip: 'limit of a rule' },
  { t: R('ODI-4: #N falls? left out'), to: n1('odi4.artifactFastFall') },
  { t: R('ODI-3: #N falls? left out'), to: n1('odi3.artifactFastFall') },
  { t: R('(?<!ODI-[34]: )(?<![\\d.])#N falls? left out'), to: (x, m, T) => both(night(x, T), (/ODI-3|3%/.test(x.box + x.row + x.t.split('left out')[0]) ? 'odi3' : 'odi4') + '.artifactFastFall') },
  // ── two times of one night ──
  { at: /ndh-dur$/, t: /^(\d+h\d\dm) · (\d+h\d\dm) recorded$/, to: each('stats.durationMin', 'stats.recordedMin') },
  { at: /m-unit$/, box: /^Duration/, t: R('^min · #N min recorded$'), to: n1('stats.recordedMin') },
  { at: /(cv-neutral|m-val)$/, box: /^Date/, t: /^(\d{4}-\d\d-\d\d)$/, to: n1('date') },
  // ── the hero ──
  { at: /readiness-date-badge$|ndh-date$|nr-date-v22$/, t: /^(\d{4}-\d\d-\d\d)$/, to: n1('date') },
  { t: R('^(?:Z2 )?#N–#N(?: bpm)?$'), at: /readiness-zone-chip|nr-kpi-val|text-blue/, box: /Z2/, to: each('newMetrics.karv.zones.z2.low', 'newMetrics.karv.zones.z2.high') },
  { at: /nr-readiness-pill$/, t: R('#N$'), to: n1('newMetrics.karv.readiness') },
  { at: /proj-range$/, t: R('lowest part: SpO₂ #N of 25'), to: n1('newMetrics.karv.scores.spo2') },
  { at: /(proj-range|fmt-note)$/, t: R('lowest part: HRV from pulse rate #N of 30'), to: n1('newMetrics.karv.scores.rmssd') },
  { at: /opc-main>\.opc-val$/, t: R('^#N$'), to: n1('hypoxicBurden.rate') },
  { at: /opc-row>\.v$/, box: /^Hypoxic/, t: R('→ #N'), to: n1('hypoxicBurden.rate') },
  { at: /opc-row>\.v$/, box: /^ODI-4/, t: R('→ #N'), to: n1('odi4.rate') },
  { at: /opc-row>\.v$/, box: /^ODI-3/, t: R('→ #N'), to: n1('odi3.rate') },
  { at: /opc-kpi-v$/, box: /Min SpO₂/, t: R('^#N%?$'), to: n1('stats.minSpo2') },
  { at: /opc-kpi-v$/, box: /Mean SpO₂/, t: R('^#N%?$'), to: n1('stats.meanSpo2') },
  { at: /opc-kpi-v$/, box: /T90/, t: R('^#N%?$'), to: n1('stats.t90pct') },
  // ── the shell ──
  { at: /#sidebarInfo/, t: R('^#N nights?'), to: ['j:#nights'] },
  { at: /#sidebarInfo/, t: /^Last: (\d{4}-\d\d-\d\d)/, to: ['j:#newest'] },
  { at: /njr-date$/, t: /^(\d\d-\d\d)$/, to: (x, m, T) => ['j:#md|n' + night(x, T)] },
  { at: /njr-idx$/, skip: 'place in a list' },
  { at: /#profileAutoText/, t: R('^#N measurements?(?: over #N days?)?$'), to: ['j:#nights', 'j:#days'] },
  { at: /#profileAutoText/, t: R('^Resting HR: #N bpm \\(nocturnal p5, median of #N of #N nights?'), to: ['j:#median|hrv.hrFloor', 'j:#have|hrv.hrFloor', 'j:#nights'] },
  { at: /#profileAutoText/, t: R('^VO₂max: #N mL/kg/min \\(median of #N of #N'), to: ['j:#median|newMetrics.vo2est.vo2est', 'j:#have|newMetrics.vo2est.vo2est', 'j:#nights'] },
  { at: /#profileAutoText/, t: R('^HR range: #N–#N bpm \\(over #N of #N'), to: ['j:#min|stats.minHr', 'j:#max|stats.maxHr', 'j:#have|stats.minHr', 'j:#nights'] },
  { at: /#profileAutoText/, t: R('p5'), skip: 'name, target or window' },
  // ── one night in the list ──
  { at: /(nr-dur|ndh-dur)$/, t: /^(\d+h\d\dm)$/, to: n1('stats.durationMin') },
  { t: /^(\d+h\d\dm) measured$/, to: n1('stats.spo2MeasuredSec', 1 / 60) },
  { t: /· (\d+h\d\dm) measured$/, to: n1('stats.spo2MeasuredSec', 1 / 60) },
  { at: /ndh-file$/, t: /^📄 (.+)$/, to: n1((k) => ['c:' + k + '|/Source']) },
  { id: 'flag', at: /(nr-chip>\.chip-label|\.fpill)$/, box: /^[A-Z0-9_]+(_pNN3)?(\(|$)/, t: /^([A-Z][A-Za-z0-9_]*_.*)$/, to: (x, m, T) => ['j:#flag|n' + night(x, T) + '|' + m[1]] },
  { at: /chip-more-btn$/, skip: 'count of hidden chips' },
  // ── tiles with their own form ──
  { at: /ss-impression$/, t: /^(.+)$/, to: n1('summary.impression') },
  { at: /cv-neutral$/, box: /^Duration/, t: /^(\d+h \d\dm)$/, to: n1('stats.durationMin') },
  { at: /m-val$/, box: /^Start/, t: /^(\d\d:\d\d)$/, to: n1((k) => fl(k, 'stats.start')) },
  { at: /m-unit$/, box: /^Start/, t: /^→ (\d\d:\d\d)$/, to: n1((k) => fl(k, 'stats.end')) },
  { at: /m-val$/, box: /^Episode range/, t: /^(\d\d:\d\d:\d\d) → (\d\d:\d\d:\d\d)$/, to: (x, m, T, g) => ['j:#clock|n' + night(x, T) + '.oscillations.' + (g === 1 ? 'first' : 'last')] },
  { at: /m-val$/, box: /^HR Range/, t: R('^#N–#N$'), to: each('stats.minHr', 'stats.maxHr') },
  { at: /m-val$/, box: /^Nadir <88/, t: R('^#N$'), to: n1((k) => ['j:#sum|n' + k + '|spo2Advanced.nadirBins.b85_87|spo2Advanced.nadirBins.below85', 'c:' + k + '|SPO2 ADVANCED/Nadir <88%']) },
  { at: /m-val$/, box: /^(SBII|pRED) Quintile/, t: /^(.+)$/, to: tileTo },
  { at: /(m-val|\.v)$/, box: /^Cheyne/, t: /^(.+)$/, to: n1('research.patScore.csLabel') },
  { at: /m-unit$/, box: /^Mean SpO₂/, t: R('^std #N'), to: n1('stats.spo2Std') },
  { at: /m-unit$/, box: /^Min SpO₂/, t: R('^max #N%'), to: n1('stats.maxSpo2') },
  { at: /m-unit$/, box: /^ODI-([34])/, t: R('· #N total'), to: (x, m, T) => both(night(x, T), 'odi' + x.box[4] + '.count') },
  { at: /m-unit$/, box: /^CT<(\d\d)/, t: R('^\\(#Ns\\)$'), to: (x, m, T) => both(night(x, T), 'ctPrecise.ct' + x.box.slice(3, 5) + 's') },
  { at: /m-unit$/, box: /^Restless/, t: R('^of #N read'), to: n1('motionProfile.totalWindows') },
  { at: /sec-count-badge$/, before: 'HR Spikes', t: R('^#N$'), to: n1('hr_spikes.count') },
  { at: /ss-note$/, t: R('implausible \\(#N% of the recording'), to: n1('newMetrics.stageProxy.remProxyPct') },
  { at: /cite-note$/, t: R('ranked by severity \\(#N\\)'), to: n1((k) => ['j:#flagged|n' + k]) },
  { at: /ss-kpi-val$/, box: /^Deep/, t: R('^#N$'), to: tileTo },
  { id: 'tile', at: BOXV, box: known, t: R('^#N'), to: tileTo },
  // ── several nights ──
  { at: /m-val$/, box: /^(Best|Worst) Night/, t: /^(\d{4}-\d\d-\d\d)$/, to: (x) => ['j:#best|' + (x.box[0] === 'B' ? 'best' : 'worst') + '|date'] },
  { at: /m-unit$/, box: /^(Best|Worst) Night/, t: R('^score #N$'), to: (x) => ['j:#best|' + (x.box[0] === 'B' ? 'best' : 'worst') + '|sleepStability.score'] },
  { at: /m-unit$/, t: R('· #N scored nights$'), to: ['j:#scored'] },
  { at: /m-(val|unit)$/, box: /^(Stability R|Trend \|)/, t: R('^#N(?=$)'), none: 'trend of the stability score' },
  { at: /mns-trend-txt/, t: R('\\(#N per day over #N scored'), none: 'trend of the stability score' },
  { at: /m-val$/, box: /^NSI Mean/, t: R('^#N$'), to: ['j:#x|nsi|central.mean'] },
  { at: /m-unit$/, box: /^NSI Mean/, t: R('^#Nn · ± #N$'), to: ['j:#x|nsi|n', 'j:#x|nsi|central.sd'] },
  { at: /m-val$/, box: /^SpO2 Night CV/, t: R('^#N%$'), to: ['j:#x|meanSpo2|central.cv*1~1'] },
  { at: /m-val$/, box: /^PB Trend/, t: R('^#N$'), to: ['j:#x|pbIndex|trend.slopePerDay'] },
  { at: /m-val$/, box: /^SOL Trend/, t: R('^#N$'), none: 'trend of the time to sleep' },
  { at: /m-unit$/, box: /^(PB|SOL) Trend/, t: R('· #N nights$'), to: ['j:#nights'] },
  { at: /m-val$/, box: /^Poor Nights/, t: R('^#N%$'), to: ['j:#poor|pct'] },
  { at: /m-unit$/, box: /^Poor Nights/, t: R('^#N of #N scored'), to: ['j:#poor|n', 'j:#scored'] },
  { at: /m-val$/, box: /^ODI-4 Δ/, t: R('^#N$'), to: ['j:#delta|odi4.rate'] },
  { at: /m-unit$/, box: /^ODI-4 Δ/, t: /(\d{4}-\d\d-\d\d) → (\d{4}-\d\d-\d\d)$/, to: ['j:#ends|odi4.rate|first', 'j:#ends|odi4.rate|last'] },
  { at: /m-val$/, box: / z( |$)/, t: R('^(?:[≥≤] )?#Nσ$'), to: (x) => [x.t.match(/[≥≤]/) ? 'j:#zcap|' + zOf(x) : 'j:#x|' + zOf(x) + '|baseline.zLatest'] },
  { at: /m-unit$/, box: / z( |$)/, t: R('^τ #N · p #N'), to: (x, m, T, g) => ['j:#x|' + zOf(x) + '|trend.mannKendall.' + (g === 1 ? 'tau' : 'p')] },
  {
    at: /mns-trend-txt/,
    t: R('(?:[≥≤] )?#Nσ'),
    to: (x, m) => {
      const b = x.t.slice(0, m.index).match(/(ODI-4|Mean SpO₂|T90|NSI|Sleep Eff|Mean HR|PB) $/),
        q = b ? ZX[b[1]] : '#no name in ' + x.t.slice(0, 30);
      return [/[≥≤]/.test(m[0]) ? 'j:#zcap|' + q : 'j:#x|' + q + '|baseline.zLatest'];
    }
  },
  { at: /#sec-trends.*span$/, t: R('· #N nights'), to: ['j:#nights'] },
  { at: /legend-item$/, t: /oldest first: (.+)$/, none: 'nights in each mean of seven days' },
  // ── the cards ──
  { at: /proj-main>\.proj-value$/, box: /^VO₂/, t: R('^#N$'), to: n1('newMetrics.vo2est.vo2est') },
  { at: /proj-range$/, box: /^VO₂/, t: R('^Range: #N – #N ml/kg/min \\(±#N SEE'), to: each('newMetrics.vo2est.vo2Low', 'newMetrics.vo2est.vo2High', 'newMetrics.vo2est.see') },
  { at: /proj-disclaimer$/, box: /^VO₂/, t: R('^⚠️ Surrogate estimate ±#N'), to: n1('newMetrics.vo2est.see') },
  { at: /pf-val$/, box: /^VO₂/, before: 'nocturnal p5)', t: R('^#N bpm$'), to: n1('newMetrics.vo2est.hrRest') },
  { at: /pf-val$/, box: /^VO₂/, before: 'HRmax/HRrest)', t: R('^#N$'), none: 'the estimate before the adjustment' },
  { at: /pf-val$/, box: /^VO₂/, t: R('^#N ml/kg/min$'), to: n1('newMetrics.vo2est.vo2est') },
  { at: /pf-val$/, box: /^VO₂/, t: R('^#N bpm$'), to: n1('newMetrics.vo2est.hrMax') },
  { at: /pf-val$/, box: /^VO₂/, t: R('^#N$'), to: n1('newMetrics.vo2est.rmssdAdj') },
  { at: /proj-factor>span$/, box: /^VO₂/, t: R('^RMSSD #Nbpm \\(1Hz proxy\\) → adj #N'), to: each('hrAdvanced.rmssd', 'newMetrics.vo2est.rmssdAdj') },
  { t: R('[Aa]ge #N (?:assumed|\\(assumed\\)|ASSUMED)'), none: 'the assumed age' },
  { at: /proj-main>\.proj-value$/, box: /^RDY/, t: R('^#N$'), to: n1('newMetrics.karv.readiness') },
  { at: /pf-val$/, box: /^RDY/, t: R('^#N / 100$'), to: n1('newMetrics.karv.readiness') },
  { at: /pf-val$/, box: /^RDY/, before: 'Sleep Arch.', t: R('^#N / #N$'), to: each('newMetrics.karv.scores.sleep', 'newMetrics.karv.scores.sleepMax') },
  { at: /pf-val$/, box: /^RDY/, t: R('^#N(?= / \\d+$)'), to: (x, m, T) => ['j:n' + night(x, T) + '.newMetrics.karv.scores.' + RDY[endKey(x, RDY)]] },
  { at: /pf-val$/, box: /^(RDY|SL)/, t: /(?<=\/ )(\d+)$/, skip: 'highest value of a score' },
  {
    at: /proj-main>\.proj-value$/,
    box: /^ZON/,
    t: R('^#N–#N$'),
    to: (x, m, T, g) => {
      const k = night(x, T),
        z = 'z' + (x.box.match(/Z(\d)/) || [])[1];
      return ['j:n' + k + '.newMetrics.karv.zones.' + z + (g === 1 ? '.low' : '.high')];
    }
  },
  { at: /proj-range$/, box: /^ZON/, t: R('^HRrest #N'), to: n1('newMetrics.karv.hrRest') },
  { at: /proj-range$/, box: /^ZON/, t: R('^HRmax #N · HRR #N'), to: each('newMetrics.karv.hrMax', 'newMetrics.karv.hrr') },
  { at: /proj-range$/, box: /^ZON/, t: R('^MAF #N · LTHR~ #N'), to: each('newMetrics.karv.mafHR', 'newMetrics.karv.lthr') },
  {
    id: 'zone',
    at: /pf-val$/,
    box: /^ZON/,
    t: R('^#N – #N bpm$'),
    to: (x, m, T, g) => {
      const l = T.filter((y) => y.at === x.at && y.box === x.box && y.own === x.own && / – .*bpm$/.test(y.t));
      return ['j:n' + night(x, T) + '.newMetrics.karv.zones.z' + ((l.indexOf(x) % 5) + 1) + (g === 1 ? '.low' : '.high')];
    }
  },
  {
    at: /pf-val$/,
    box: /^TI/,
    t: R('^#N ?%?$'),
    to: (x, m, T) => {
      const n = String(x.before).match(/T(\d\d) < \d\d%$/);
      return ['j:n' + night(x, T) + '.research.tIdx.' + (n ? n[1] : '?') + '.pct', 'c:' + night(x, T) + '|T-INDEX/T' + (n ? n[1] : '?')];
    }
  },
  { at: /proj-main>\.proj-value$/, box: /^TI/, t: R('^#N$'), to: n1('research.tIdx.90.pct') },
  { at: /proj-badge$/, box: /^TI/, t: R('^T90 #N%'), to: n1('research.tIdx.90.pct') },
  { at: /proj-main>\.proj-value$/, box: /^SL/, t: R('^#N$'), to: n1('sleepStability.score') },
  { at: /pf-val$/, box: /^SL/, before: 'Composite', t: R('^#N(?= / 100$)'), to: n1('sleepStability.score') },
  {
    at: /pf-val$/,
    box: /^SL/,
    t: R('^#N(?= / 100$)'),
    to: (x, m, T) => {
      const s = SLC[endKey(x, SLC)],
        k = night(x, T);
      return ['j:n' + k + '.sleepStability.components.' + s, ...(CSVS[s] ? ['c:' + k + '|SLEEP STABILITY/' + CSVS[s]] : [])];
    }
  },
  // ── the value that a chart prints beside its last point, or above a bar ──
  { id: 'chart value', at: /svg>text$/, box: CHART_RE, when: afterDate, t: R('^#N$'), to: (x) => ['j:#last|' + CHART.find(([l]) => x.box.startsWith(l))[1]] },
  { at: /svg>text$/, box: /^7-Day Rolling/, when: afterDate, t: R('^#N$'), none: 'mean of seven days' },
  {
    id: 'bar value',
    at: /svg>text$/,
    box: /^Movement & Rest/,
    when: afterDate,
    t: R('^#N$'),
    to: (x, m, T) => {
      let i = T.indexOf(x),
        n = 0;
      while (!/^\d\d-\d\d$/.test(T[i - 1].t)) {
        i--;
        n++;
      }
      const k = CUR.nights.length;
      return ['j:#nth|' + (n % k) + (n < k ? '|motionProfile.motionPct' : '|motionProfile.arousalIndex')];
    }
  },
  // ── charts of one night ──
  {
    at: /cite-note$/,
    t: R('^#N min asleep · #N min awake(?: · #N min not scored)?'),
    to: (x, m, T, g) => (g === 3 ? ['j:n' + night(x, T) + '.newMetrics.sleepWake.unscoredMin'] : ['j:n' + night(x, T) + '.newMetrics.sleepWake.' + (g === 1 ? 'asleepMin' : 'wakeMin')])
  },
  { t: R('^#N desaturations? shaded'), to: n1('odi4.count') },
  { t: R('^#N periodic-breathing episodes? shaded'), to: n1('oscillations.episodeCount') },
  { at: /rect>title$/, t: R('· #N min$'), none: 'minutes at each SpO₂ level' },
  { at: /rect>title$/, skip: 'scale of a chart' },
  { at: /oxStageNet|cite-note$/, t: R('^#N of #N epochs scored · #N refused'), none: 'counts of the stage network' },
  { at: /cite-note$/, t: R('own: SpO₂ #N · pulse #N \\(of #N'), none: 'counts of the stage network' },
  { at: /q-val$/, box: /\| (Coverage|Flatline share|Epoch population|Night drift|Reference Δ) \|/, t: /^(.+)$/, none: 'signal quality fact of one channel' },
  { t: R('^HR Profile · #N of #N rows carried'), to: each('hrProfile.hrCoveredN', 'hrProfile.hrSpanN') },
  { at: /sq-qual$/, t: R('^over #N h'), none: 'signal quality fact with no field' },
  { at: /mini-sub$/, t: R('^#N listed · #N read · #N not-read · #N not-applicable'), none: 'count of side files' },
  { at: /summary$/, t: R('^#N not-read'), none: 'count of side files' },
  // ── the profile ──
  { id: 'profile', at: /#pz\d/, t: R('^#N–#N'), none: 'training zone of the profile' },
  { id: 'profile', at: /prof-derived-item$/, t: R('^~?#N'), none: 'derived body value' },
  { id: 'profile', at: /prof-sublabel$/, t: R('(?:default|avg|typical|norm|= |floor|detected)[^\\d]{0,14}#N'), none: 'norm or default of the profile' },
  { id: 'profile', at: /#profileWtHtHint/, t: R('age #N.*?: #N kg / #N cm .*: #N kg'), none: 'norm or default of the profile' },
  {
    at: /srb-note$/,
    t: R('^Healthy persons of all ages \\(Gries #N, #N persons\\): .* was #N % on average \\(SD #N\\)\\. Above #N years it was #N % \\(SD #N\\)\\. .* was #N % on average \\(SD #N\\)'),
    none: 'figures of healthy persons from Gries 1996, and no result of the night'
  },
  { t: /^(Superior .*|Excellent .*|Good .*|Average .*|Elite .*|Fair .*|Poor .*)$/, at: /(proj-badge|proj-factor>.*|fmt-note)$/, box: /VO₂/, to: n1('newMetrics.vo2est.vo2Category') },
  { at: /ss-kpi-sub$/, box: /^HR Max/, t: /^(.*\d.*)$/, to: n1('newMetrics.vo2est.hrMaxSource') },
  { at: /proj-factor>span$/, t: /^HR Max \((.*)\)$/, to: n1('newMetrics.vo2est.hrMaxSource') },
  { t: /last (\d+) s are/, none: 'counts of the stage network' },
  // ── no result ──
  { at: /#genDays/, skip: 'control' },
  { at: /mns-trend-txt/, t: /ODI-4(?= [-≥≤\d])/, skip: 'name of a value' },
  { at: /mns-row-label>span$/, skip: 'method, limit or advice' },
  { at: /logo-sub|version-badge|upload-(title|desc)|\.dxl|chart-note|topBadge|div>h2$/, skip: 'version, license or source' },
  { at: />text$/, skip: 'scale of a chart' },
  { at: /motion-heatmap-grid/, skip: 'scale of a chart' },
  { at: /gc-(btn|range-val)$/, skip: 'control' },
  { at: /prof-|#profile|pdi-formula|dxp-|\.pd-/, skip: 'method of a norm' },
  { at: /sq-|q-sub$|q-note|mini-sub$/, skip: 'name of a channel or a method' },
  { at: /(chart-title|legend-item|legend-item>span|chart-legend>.*|chart-wrap>.*)$/, skip: 'title or legend of a chart' },
  { at: /(m-label|kpi-label|chip-label|ss-label|opc-kpi-l|rs-label|opc-row>span|span>span|strong|proj-factor>span|sec-label|sec-label>span|nr-kpi-label|mshLabel|srbLabel)$/, skip: 'name of a value' },
  { at: /(m-unit|proj-unit|ss-kpi-sub|ss-kpi-label)$/, skip: 'unit, range or window' },
  {
    at: /(proj-(badge|note|disclaimer|cite|range)|opc-cite|cite-note|cite-note>code|hrv-proxy-note|readiness-(tier|note)|ss-note|div>span|proj-factor>.*|sec-section>\.metric|sec-section>.*)$/,
    skip: 'method, limit or advice'
  }
];
const CSVS = { spo2Stab: 'SpO2 Stability Score', hrFloor: 'HR Floor Score', motion: 'Motion Score', pb: 'PB Windows Score', hypoxicBurden: 'Hypoxic Burden Score', t95: 'T95 Score' };
/* The page of a loaded export shows a card above the night. */
export const reviewRules = [
  { at: /ocl-sub$/, t: /^(\d{4}-\d\d-\d\d) · (\d+h\d\dm)(?: · (\d+) nights?)$/, to: ['j:#newest', 'j:n0.stats.durationMin', 'j:#nights'] },
  {
    at: /ocl-sub$/,
    t: /^(\d{4}-\d\d-\d\d) → (\d{4}-\d\d-\d\d) · (\d+h\d\dm) total(?: \((\d+) of (\d+) nights timed\))?(?: \((\d+h\d\dm) recorded\))? · (\d+) nights$/,
    to: ['j:#edge|first', 'j:#edge|last', 'j:#total|stats.durationMin', 'j:#have|stats.durationMin', 'j:#nights', 'j:#total|stats.recordedMin', 'j:#nights']
  },
  { at: /ocl-impression$/, t: /^(.+)$/, to: ['j:n0.summary.impression'] },
  // ── the card of a loaded export ──
  ...[
    ['ODI-4', 'odi4.rate', '/hr'],
    ['Mean SpO₂', 'stats.meanSpo2', '%'],
    ['Min SpO₂', 'stats.minSpo2', '%'],
    ['T90', 'stats.t90pct', '%'],
    ['Hypoxic Burden', 'hypoxicBurden.rate', ''],
    ['Sleep Stability', 'sleepStability.score', '(?=/100)'],
    ['Oximetry grade', 'research.mos.mos', '(?= of 4)']
  ].map(([l, p, u]) => ({ at: /k-val$/, before: l, t: R('^#N' + u), to: (x, m, T) => (ZL(x) && trendCard(x, T) ? trendRef(x) : n1(p)(x, m, T)) })),
  { at: /k-val$/, before: 'NSI', t: R('^#N$'), to: trendRef },
  { at: /k-val$/, before: 'Sleep Eff', t: R('^#N$'), to: trendRef },
  { at: /k-val$/, before: 'Mean HR', t: R('^#N$'), to: trendRef },
  ...['ODI-4', 'Mean SpO₂', 'T90'].map((l) => ({ at: /k-val$/, before: l, t: R('^#N$'), to: trendRef })),
  {
    at: /ocl-sub$/,
    t: /^(\d{4}-\d\d-\d\d) → (\d{4}-\d\d-\d\d) · (\d+h\d\dm) total(?: \((\d+) of (\d+) nights timed\))?(?: \(\d+h\d\dm recorded\))? · (\d+) nights$/,
    to: ['j:#edge|first', 'j:#edge|last', 'j:#total|stats.durationMin', 'j:#have|stats.durationMin', 'j:#nights', 'j:#nights']
  },
  { at: /ocl-sec$/, t: /^Key Measurements · latest night \((\d{4}-\d\d-\d\d)\)$/, to: ['j:#newest'] },
  { at: /ocl-tlrow>\.tl-t$/, t: /^(\d\d-\d\d) (\d\d:\d\d:\d\d)$/, to: (x, m, T, g) => ['j:#evAt|' + evNo(x, T) + (g === 1 ? '|md' : '|t')] },
  { at: /k-val$/, t: /(\/100|of 4)$/, skip: 'highest value of a score' },
  { at: /k-note$/, t: R('^#N events'), to: n1('odi4.count') },
  { at: /k-note$/, t: R('^min #N%$'), to: n1('stats.minSpo2') },
  { at: /k-note$/, skip: 'unit or limit' },
  { at: /k-lab$/, skip: 'name of a value' },
  { at: /ocl-sec$/, t: R('· #N events$'), to: ['j:#nev'] },
  { at: /ocl-tlrow>\.tl-t$/, t: /^(\d\d:\d\d:\d\d)$/, to: (x, m, T) => ['j:#evAt|' + evNo(x, T) + '|t'] },
  { at: /ocl-tlrow>\.tl-conf$/, t: R('^conf #N$'), to: (x, m, T) => ['j:#evAt|' + evNo(x, T) + '|conf'] },
  { at: /tl-meta$/, t: R('^cycle #Ns · #N crossings'), to: (x, m, T, g) => ['j:#evAt|' + evNo(x, T) + (g === 1 ? '|meta.cycleLen' : '|meta.crossings')] },
  { at: /tl-meta$/, t: /^−(\d[\d.]*)% · nadir (\d[\d.]*)% · (\d[\d.]*)s/, to: (x, m, T, g) => ['j:#evAt|' + evNo(x, T) + '|meta.' + ['depth', 'nadir', 'duration'][g - 1]] },
  { at: /ocl-tlmore$/, t: R('^\\+ #N more events · #N desaturations? · #N periodic-breathing total$'), to: ['j:#evRest', 'j:#evCount|desat_event', 'j:#evCount|periodic_breathing'] },
  { at: /orb-meta>code$/, skip: 'version or time of the export' },
  { at: /ocl-disc/, skip: 'version, license or source' },
  ...rules
];
export const META = /^(schema|kernel|recording\.(startEpochMs|endEpochMs)|timeseries)|\.(version|threshold|min|max)$|tMs$|EpochMs$/;
export const EXPORTS = { json: 'JSON', csv: 'summary CSV' };
