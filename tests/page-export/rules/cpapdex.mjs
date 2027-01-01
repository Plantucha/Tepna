// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The table of names of CPAPDex: which export field holds each number of the page. Page of origin/main 796900c536.
import { csvRows, dig, look } from '../compare.mjs';
const N = '([-−+]?\\d[\\d,]*(?:\\.\\d+)?|[—–])';
const R = (s, f = '') => new RegExp(s.replaceAll('#N', N), f);
/** CSV column → the field of the night in the JSON, and the digits that the JSON keeps. */
const O = 'oximetry.0.',
  M = 'metrics.',
  X = 'crossNight.metrics.';
export const CSV_JSON = {
  Date: '#day',
  'Recorded h': 'recording.therapyHours',
  'Mask-on h': M + 'usageHours',
  'Mask-on h absent reason': '#usageReason',
  Sessions: 'recording.sessionCount',
  'Residual AHI (/hr)': M + 'residualAHI',
  'AHI events off the mask': M + 'nAhiOffMaskOn',
  'RERA off the mask': M + 'nReraOffMaskOn',
  'Obstructive (/hr)': M + 'obstructiveIndex',
  'Central (/hr)': M + 'centralIndex',
  'Median Pressure (cmH2O)': M + 'medianPressure',
  'P95 Pressure (cmH2O)': M + 'p95Pressure',
  'Large Leak (%)': M + 'largeLeakPct',
  'Median Leak (L/min)': M + 'medianLeak',
  'ODI (/hr)': O + 'odi',
  'T90 (%)': O + 't90Pct',
  'SpO2 Nadir (%)': O + 'spo2Nadir',
  'SpO2 Mean (%)': O + 'spo2Mean',
  'SpO2 absent reason': O + 'reason'
};
const CSV_OF = Object.fromEntries(Object.entries(CSV_JSON).map(([c, p]) => [p, c]));
const day = (ms) => new Date(ms).toISOString().slice(0, 10),
  clock = (ms) => new Date(ms).toISOString().slice(11, 16);
const sum = (v) => (v.includes(null) ? null : v.reduce((a, b) => a + b, 0));

/* The words of the page for a length of time. */
const spanText = (q) => (q == null ? null : q < 60 ? `${Math.round(q)} second${Math.round(q) === 1 ? '' : 's'}` : q < 5400 ? `${+(q / 60).toFixed(1)} min` : `${(q / 3600).toFixed(1)} h`);
const hourText = (q) => {
  const m = Math.round(q);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
};
const ends = (n) => {
  const S = n.recording.sessions;
  return [Math.min(...S.map((q) => q.startEpochMs)), Math.max(...S.map((q) => q.startEpochMs + q.durMin * 6e4))];
};
const KIND = {
  CA: (e) => e.impulse === 'apnea' && e.meta.class === 'central',
  OA: (e) => e.impulse === 'apnea' && e.meta.class === 'obstructive',
  H: (e) => e.impulse === 'hypopnea',
  scored: (e) => /^(apnea|hypopnea|rera)$/.test(e.impulse),
  ahi: (e) => /^(apnea|hypopnea)$/.test(e.impulse),
  dip: (e) => e.impulse === 'desat_event',
  leak: (e) => e.impulse === 'large_leak',
  pb: (e) => e.impulse === 'periodic_breathing'
};
const sortEv = (n, k) => n.ganglior_events.filter(KIND[k]).sort((a, b) => a.tMs - b.tMs);

const TWICE = [
  ['crossMetrics.ahi', M + 'residualAHI'],
  ['crossMetrics.odi', O + 'odi'],
  ['crossMetrics.t90', O + 't90Pct'],
  ['crossMetrics.largeLeakPct', M + 'largeLeakPct']
];
let CUR = null; // the exports of the state in work
export function exportsOf(files) {
  const top = JSON.parse(files.again || files.json),
    nights = top.nights || [top],
    raw = top.nights ? { ...top } : {};
  delete raw.nights;
  nights.forEach((n, i) => {
    raw['n' + i] = n;
  });
  const also = new Set(),
    use = (p) => also.add('j:' + p),
    rows = files.csv ? csvRows(files.csv) : null;
  const order = nights.map((n, i) => i).sort((a, b) => nights[b].recording.startEpochMs - nights[a].recording.startEpochMs),
    last = order[0];
  /* A loaded export prints the newest night first, and the events of one night in the order of the file. */
  const evs = () => order.flatMap((i) => nights[i].ganglior_events);
  const sp = {
    day: (k) => {
      use(k + '.recording.startEpochMs');
      return day(dig(raw, k).recording.startEpochMs);
    },
    usageReason: (k) => {
      const m = dig(raw, k).metrics;
      use(k + '.metrics.usageReason');
      return m.usageReason ?? (m.usageHours == null ? undefined : null);
    },
    hhmm: (k) => clock(dig(raw, k).recording.startEpochMs),
    ev: (i, p) => {
      use('n' + last + '.ganglior_events.*.' + p);
      return dig(evs()[+i] ?? {}, p);
    },
    oxi: (k, how, f) => {
      const v = dig(raw, k)
        .oximetry.filter((o) => o.available)
        .map((o) => o[f]);
      use(k + '.oximetry.*.' + f);
      const h = v.filter((x) => x != null);
      return v.includes(undefined) ? undefined : how === 'reason' ? v[0] : !h.length ? null : how === 'min' ? Math.min(...h) : sum(h);
    },
    oxiN: () => dig(raw, 'n' + last).oximetry.filter((o) => o.available).length,
    evDay: (i) => day(evs()[+i].tMs).slice(5),
    evLen: () => evs().length,
    evMore: () => evs().length - 40,
    evApnea: () => evs().filter((e) => /^(apnea|hypopnea)$/.test(e.impulse)).length,
    len: (p) => dig(raw, p)?.length,
    nights: () => nights.length,
    edge: (w) => day(nights[order.at(w === 'last' ? 0 : -1)].recording.startEpochMs),
    total: () => sum(nights.map((n) => n.recording.therapyHours)),
    sess: (i, w) => {
      const s = nights[last].recording.sessions[+i];
      if (!s) return undefined;
      use('n' + last + '.recording.sessions.*.startEpochMs');
      return w === 'no' ? 'S' + (s.idx + 1) : clock(s.startEpochMs + (w === 'end' ? s.durMin * 6e4 : 0));
    },
    sessEv: (i) => {
      const S = nights[last].recording.sessions,
        s = S[+i],
        e = s.startEpochMs + s.durMin * 6e4;
      if (S.some((q) => q !== s && q.startEpochMs < e && q.startEpochMs + q.durMin * 6e4 > s.startEpochMs)) return undefined;
      return nights[last].ganglior_events.filter((v) => /^(apnea|hypopnea|rera)$/.test(v.impulse) && v.tMs >= s.startEpochMs && v.tMs < e).length;
    },
    /* ── the pages of the new look ── */
    longDay: (k) => new Date(dig(raw, k).recording.startEpochMs).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' }),
    chartDay: (d) => (d === 'undefined' ? undefined : dayS(Date.parse(d))),
    hourDash: () => null,
    series: (d, m) => {
      const s = top.crossNight?.series;
      if (!s) return sp.seriesOne(d, m);
      use('crossNight.series.*.values.' + m);
      return s.find((q) => day(q.t0Ms) === d)?.values[m];
    },
    seriesOne: (d, m) => {
      const n = nights.find((q) => day(q.recording.startEpochMs) === d);
      return n ? n.metrics[m] : undefined;
    },
    span: () => {
      const e = ends(nights[last]);
      return spanText((e[1] - e[0]) / 1000);
    },
    endClock: () => clock(ends(nights[last])[1]),
    gapSum: () => {
      use('n' + last + '.recording.offMaskGaps.*.gapMin');
      return sum((nights[last].recording.offMaskGaps || []).map((g) => g.gapMin ?? 0));
    },
    gapText: () => spanText(sp.gapSum() * 60),
    nev: (k) => sortEv(nights[last], k).length,
    evk: (k, i, p) => {
      const e = sortEv(nights[last], k)[+i];
      if (e) use('n' + last + '.ganglior_events.*.' + p);
      return e ? (p === 'hhmm' ? clock(e.tMs) : dig(e, p)) : undefined;
    },
    inHour: (k, h) => {
      const a = ends(nights[last])[0] + h * 36e5;
      return sortEv(nights[last], k).filter((e) => e.tMs >= a && e.tMs < a + 36e5).length;
    },
    leak: (w) => {
      const l = sortEv(nights[last], 'leak');
      for (const q of ['nRuns', 'runSec']) use('n' + last + '.ganglior_events.*.meta.' + q);
      return w === 'n' ? sum(l.map((e) => e.meta.nRuns)) : spanText(sum(l.map((e) => e.meta.runSec)));
    },
    pb: (w) => {
      const l = sortEv(nights[last], 'pb');
      return w === 'n' ? l.length : spanText(sum(l.map((e) => e.meta.durSec)));
    },
    onText: () => hourText(sum(nights[last].recording.sessions.map((q) => q.usageHours)) * 60),
    recText: () => hourText(sum(nights[last].recording.sessions.map((q) => q.durMin))),
    provTime: () => {
      const t = top.schema.provenance?.generated ?? top.schema.generated;
      return t.slice(0, 19).replace('T', ' ');
    }
  };
  const get = (o) => (k) => {
    if (k[0] === '#') {
      const [n, ...a] = k.slice(1).split('|');
      if (!sp[n]) return undefined;
      return sp[n](...a);
    }
    return dig(o, k);
  };
  const exp = { j: { get: get(raw), raw, also } };
  if (rows) {
    const h = rows[0],
      body = rows.slice(1),
      num = (c) => body.map((r) => r[h.indexOf(c)]).map((v) => (v === '' ? null : +v)),
      on = () => num('Mask-on h');
    const cs = {
      nights: () => body.length,
      day: (i) =>
        dayS(
          Date.parse(
            body
              .map((r) => r[0])
              .sort()
              .at(+i)
          )
        ),
      scored: () => on().filter((v) => v != null).length,
      kept: () => on().filter((v) => v != null && v >= 4).length,
      share: () => {
        const v = on().filter((x) => x != null);
        return v.length ? (100 * v.filter((x) => x >= 4).length) / v.length : null;
      },
      span: () => {
        const d = body.map((r) => Date.parse(r[0]));
        return (Math.max(...d) - Math.min(...d)) / 864e5 + 1;
      },
      ahiN: () => num('Residual AHI (/hr)').filter((v) => v != null).length,
      ahiHours: () => {
        const a = num('Residual AHI (/hr)');
        return sum(on().filter((_, i) => a[i] != null));
      },
      ahiMean: () => {
        const a = num('Residual AHI (/hr)'),
          w = on();
        let s = 0,
          t = 0;
        a.forEach((v, i) => {
          if (v != null && w[i] != null) {
            s += v * w[i];
            t += w[i];
          }
        });
        return t ? s / t : null;
      }
    };
    exp.c = {
      days: body.map((r) => r[0]),
      get: (k) => {
        if (k[0] === '#') return cs[k.slice(1).split('|')[0]](k.split('|')[1]);
        const i = k.indexOf('|'),
          r = body.find((r) => r[0] === k.slice(0, i)),
          c = h.indexOf(k.slice(i + 1));
        return r && c >= 0 ? (r[c] ?? '') : undefined;
      }
    };
  }
  if (files.again) {
    const o = JSON.parse(files.json),
      on = o.nights || [o],
      was = o.nights ? { ...o } : {};
    delete was.nights;
    on.forEach((n, i) => {
      was['n' + i] = n;
    });
    exp.o = { get: get(was), raw: was };
  }
  CUR = { nights, raw, exp, last, k: 'n' + last, day: day(nights[last].recording.startEpochMs) };
  return exp;
}
export const reviewExports = (files) => exportsOf(files);

/* With two oximeter sessions the page pools them. The JSON holds the pooled rate and the pooled T90 in crossMetrics, and the other values for each session only. */
const POOL = {
  [O + 'odi']: (k) => k + '.crossMetrics.odi',
  [O + 't90Pct']: (k) => k + '.crossMetrics.t90',
  [O + 'spo2Nadir']: (k) => '#oxi|' + k + '|min|spo2Nadir',
  [O + 'spo2Mean']: (k) => '#no pooled mean in ' + k,
  [O + 'artifactCount']: (k) => '#oxi|' + k + '|sum|artifactCount',
  [O + 'levelChangeCount']: (k) => '#oxi|' + k + '|sum|levelChangeCount',
  [O + 'reason']: (k) => '#oxi|' + k + '|reason|reason'
};
const lanes = (k) => CUR.raw[k].oximetry.filter((o) => o.available).length;
const field = (k, p) => 'j:' + (p[0] === '#' ? p + '|' + k : POOL[p] && lanes(k) > 1 ? POOL[p](k) : k + '.' + p);
/** The JSON field of the night on the page, and the CSV cell that holds it. */
const both = (p) => [field(CUR.k, p), ...(CUR.exp.c && CSV_OF[p] ? ['c:' + CUR.day + '|' + CSV_OF[p]] : [])];
const f =
  (...ps) =>
  (x, m, T, g) =>
    both(ps[g - 1]);
const j =
  (...ps) =>
  (x, m, T, g) => [field(CUR.k, ps[g - 1])];
export const pairs = (exp) => {
  if (!exp.c) return [];
  const out = [];
  for (const d of exp.c.days) {
    const i = CUR.nights.findIndex((n) => day(n.recording.startEpochMs) === d);
    for (const [c, p] of Object.entries(CSV_JSON)) out.push(i < 0 ? ['c:' + d + '|' + c, 'j:#no night ' + d] : ['c:' + d + '|' + c, field('n' + i, p)]);
  }
  /* One value in two places of the JSON. */
  CUR.nights.forEach((n, i) => {
    for (const [a, b] of TWICE) if (b[0] !== 'o' || lanes('n' + i) < 2) out.push(['j:n' + i + '.' + a, 'j:n' + i + '.' + b]);
    if (n.recording.sessionCount === 1) out.push(['j:n' + i + '.recording.therapyHours', 'j:n' + i + '.recording.durSec', 1 / 3600]);
  });
  const cn = CUR.raw.crossNight;
  if (cn) {
    out.push(['j:crossNight.window.count', 'j:#nights'], ['j:nightCount', 'j:#nights']);
    cn.series.forEach((q, k) => {
      const i = CUR.nights.findIndex((n) => n.recording.startEpochMs === q.t0Ms);
      for (const m of Object.keys(cn.metrics)) out.push(['j:crossNight.series.' + k + '.values.' + m, 'j:n' + i + '.' + (m === 'odi' ? O : M) + m]);
      CUR.exp.j.also.add('j:crossNight.series.*.values.odi');
      for (const m of Object.keys(cn.metrics)) CUR.exp.j.also.add('j:crossNight.series.*.values.' + m);
    });
  }
  return out;
};
/** A loaded export against the export that the page writes after the load: each number. */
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
    if (typeof v === 'number' || v === null) out.push(['o:' + p, 'j:' + p]);
  };
  walk(exp.o.raw, '');
  return out;
};

// ── the label of the page and the field ──
const NAME = {
  'Residual AHI': M + 'residualAHI',
  'Usage Hours': M + 'usageHours',
  Usage: M + 'usageHours',
  'Recorded Hours': 'recording.therapyHours',
  'Median Pressure': M + 'medianPressure',
  'Med. Pressure': M + 'medianPressure',
  'Large Leak %': M + 'largeLeakPct',
  'Large Leak': M + 'largeLeakPct',
  ODI: O + 'odi',
  'ODI (3%)': O + 'odi',
  'Periodic Breathing': M + 'periodicBreathingPct',
  'Obstructive Index': M + 'obstructiveIndex',
  Obstructive: M + 'obstructiveIndex',
  'Central Apnea Index': M + 'centralIndex',
  Central: M + 'centralIndex',
  'Hypopnea Index': M + 'hypopneaIndex',
  'RERA Index': M + 'reraIndex',
  '95th-%ile Pressure': M + 'p95Pressure',
  'Pressure Range': M + 'pressureRange',
  'Pressure Range (IQR)': M + 'pressureRange',
  'Pressure Envelope (IQR)': M + 'pressureEnvIqr',
  'EPR Delta': M + 'eprDelta',
  '95th-%ile EPAP': M + 'epap95',
  'Median Leak': M + 'medianLeak',
  '95th-%ile Leak': M + 'p95Leak',
  'Leak CV': M + 'leakCV',
  'Resp Rate': M + 'respRateMedian',
  'Breath Rate': M + 'breathRate',
  'Breath Rate (flow-derived)': M + 'breathRate',
  'I:E Ratio': M + 'ieRatio',
  'Tidal Volume': M + 'tidVolMedian',
  'Minute Ventilation': M + 'minVentMedian',
  'Flow-Limited %': M + 'flowLimitedPct',
  'Snore %': M + 'snorePct',
  T90: O + 't90Pct',
  'SpO₂ Nadir': O + 'spo2Nadir',
  'Mean SpO₂': O + 'spo2Mean',
  'Artifact desats': O + 'artifactCount',
  'Level changes': O + 'levelChangeCount',
  Sessions: 'recording.sessionCount'
};
const label = (x) => x.box.split(' | ').find((l) => Object.hasOwn(NAME, l));
const named = (x) => {
  const l = label(x);
  return l ? both(NAME[l]) : ['j:#no name for ' + x.box.slice(0, 30)];
};
const row = (x) => (Object.hasOwn(NAME, x.row) ? both(NAME[x.row]) : ['j:#no name for ' + x.row]);
const count = (x, T, re) => T.slice(0, T.indexOf(x) + 1).filter((y) => re.test(y.at) && y.box === x.box).length - 1;
const ev = (p) => (x, m, T, g) => ['j:#ev|' + count(x, T, /(evt|ccl-ev)-t$/) + '|' + [].concat(p)[g - 1]];
const se =
  (...ps) =>
  (x, m, T, g) => ['j:' + (ps[g - 1][0] === '#' ? '#sess|' + count(x, T, /sess-tag$/) + '|' + ps[g - 1].slice(1) : CUR.k + '.recording.sessions.' + count(x, T, /sess-tag$/) + '.' + ps[g - 1])];
const rowDay = (x, T) =>
  T.slice(0, T.indexOf(x) + 1)
    .filter((y) => /sess-list>\.sess-row>\.sess-clock$/.test(y.at))
    .at(-1).t;
/** One number of the list of nights: the CSV row of that date, and the JSON when it holds the night. */
const list =
  (...cols) =>
  (x, m, T, g) => {
    const d = rowDay(x, T),
      i = CUR.nights.findIndex((n) => day(n.recording.startEpochMs) === d),
      c = cols[g - 1],
      p = CSV_JSON[c];
    return ['c:' + d + '|' + c, ...(i < 0 ? [] : ['j:n' + i + '.' + p])];
  };
const TREND = {
  'Residual AHI': 'residualAHI',
  'Usage Hours': 'usageHours',
  'Large Leak %': 'largeLeakPct',
  'Central Apnea Index': 'centralIndex',
  ODI: 'odi',
  'Periodic Breathing': 'periodicBreathingPct'
};
// ── the pages of the new look ──
Object.assign(NAME, {
  'Breath Rate, Flow': M + 'breathRate',
  'Flow-Limited': M + 'flowLimitedPct',
  Snore: M + 'snorePct',
  'Pressure Envelope': M + 'pressureEnvIqr',
  'Seal Score': 'quality.sqi'
});
const title = (x) => x.box.split(' | ')[0];
/** The last event of one kind before the blue line of the same time line. */
const lastEv = (x, T, k, p) => {
  const id = x.at.match(/#(\w\w)v-/)[1],
    tag = T.find((y) => y.at.startsWith('#' + id + 'Tag')),
    n = CUR.nights[CUR.last],
    a = ends(n)[0],
    [h, m, s] = tag.t.split(':').map(Number);
  let at = Math.floor(a / 864e5) * 864e5 + (h * 3600 + m * 60 + (s || 0)) * 1000;
  if (at < a) at += 864e5;
  const l = sortEv(n, k).filter((e) => e.tMs <= at);
  return ['j:#evk|' + k + '|' + (l.length - 1) + '|' + p];
};
/** The place of a mark among the marks of its lane. The same mark has one place in each time line. */
const mark = (x, T, k, re) => {
  const l = T.slice(0, T.indexOf(x) + 1),
    at = x.at.slice(0, x.at.indexOf('.'));
  return [
    'j:#evk|' + k + '|' + (l.filter((y) => y.at.startsWith(at) && /tl-word$/.test(y.at) && re.test(y.t)).length - 1) + '|' + (k === 'dip' && /%/.test(re.source) ? 'meta.depthPct' : 'meta.durSec')
  ];
};
const barNo = (x, T) => T.filter((y) => y.own === x.own && y.box === x.box && /cx-fp>\S+>u$/.test(y.at)).indexOf(x);
const dayS = (ms) => new Date(ms).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' });
/** The nights of a chart, the oldest first. A chart of the last nights holds 14 of them. */
const chartDays = (x) => {
  const d = CUR.exp.c ? CUR.exp.c.days.slice().sort() : CUR.nights.map((n) => day(n.recording.startEpochMs)).sort();
  return / of the Last Nights$/.test(title(x)) ? d.slice(-14) : d;
};
const nightRefs = (d, p) => {
  const i = CUR.nights.findIndex((n) => day(n.recording.startEpochMs) === d);
  return [...(CUR.exp.c && CSV_OF[p] ? ['c:' + d + '|' + CSV_OF[p]] : []), ...(i < 0 ? [] : [field('n' + i, p)])];
};
const TREND_OF = (x) => NAME[title(x).replace(/ of the Last Nights$/, '')];
const COL = { 1: M + 'usageHours', 2: 'recording.sessionCount', 3: M + 'residualAHI', 4: M + 'largeLeakPct', 5: O + 'odi' };
const sesNo = (x) => +x.row.match(/^S(\d+)/)[1] - 1;
const CURVE = 'value of one minute, or a count of minutes';

const FACT = 'signal quality fact of one channel',
  SIDE = 'count of side files';

/** The night of one row of the hour table. The row shows `Mon 8 Jun`, the day of the evening: a start before noon belongs to the day before. */
const hourNight = (x) => {
  const n = CUR.nights.find((q) => dayS(q.recording.startEpochMs - 432e5) === x.row.split(' ').slice(1).join(' '));
  return n ? day(n.recording.startEpochMs) : '';
};
const chartRules = [
  // ── the signals around each dip ──
  { at: /#oxMore\.cx-sum>\.card>\.da-say(>b)?$/, t: /^(.+)$/, none: 'result of the chart of the dips, which no export holds' },
  { at: /\.da-around>\.da-row>\.da-name>(p>b|small)$/, t: /^(.+)$/, none: 'result of the chart of the dips, which no export holds' },
  { at: /#oxMore\.cx-sum>\.card>\.da-legend>span$/, t: R('(?<=^one dip .*, of )#N\\)$'), to: () => ['j:#oxi|' + CUR.k + '|sum|desatCount'] },
  { at: /#oxMore\.cx-sum>\.card>\.da-legend>span$/, t: R('^one dip \\(oxygen #N, pulse #N,'), none: 'count of the dips that have a line in the chart' },
  { at: /#oxMore\.cx-sum>\.card>\.da-legend>span$/, skip: 'key of a chart' },
  { at: /\.da-around>\.da-row>\.da-plot>\.da-(ticks|secs)>span$/, skip: 'scale of a chart' },
  { at: /#oxMore\.cx-sum>\.card>\.tl-foot$/, t: /^(From 5 dips the card|The pulse is the change).*$/, skip: 'method of a chart' },
  // ── the events of each hour by night ──
  { at: /\.da-table>tbody>.*\.da-total>b$/, t: R('^#N$'), to: (x) => nightRefs(hourNight(x), M + 'residualAHI') },
  { at: /\.da-table>tbody>.*\.da-(part>span|part>span>small|q\d|no)$/, t: R('^#N(?:\\s*min)?$'), none: 'count of the events in one hour with the mask on, or its minutes' },
  { at: /\.da-table>tbody>.*(tr|\.da-now)>th$/, skip: 'name of a row' },
  { at: /#nyMore\.cx-sum>\.card>\.da-legend>span(>\.da-no)?$/, skip: 'key of a chart' }
];
export const rules = [
  ...chartRules,
  // ── the head of the page ──
  { at: /#ovNight/, t: /^(\d+ \w+ \d{4})$/, to: () => ['j:#longDay|' + CUR.k] },
  { at: /#ovRange/, t: /^(\d\d:\d\d) – (\d\d:\d\d) \((.*)\)$/, to: (x, m, T, g) => ['j:' + ['#hhmm|' + CUR.k, '#endClock', '#span'][g - 1]] },
  { at: /#ovCover/, t: /^(.*) between the sessions$/, to: ['j:#gapText'] },
  { at: /#cxSideName/, t: R('^#N nights open'), to: () => (CUR.exp.c ? ['c:#nights'] : ['j:#nights']) },
  // ── the cards ──
  { at: /ov-tv$/, box: /^Nights \|/, t: R('^#N$'), to: () => ['c:#nights'] },
  { at: /ov-ts$/, box: /^Nights \|/, t: /^(\d+ \w{3}) – (\d+ \w{3})$/, to: (x, m, T, g) => ['c:#day|' + (g === 1 ? 0 : -1)] },
  { at: /ov-tv$/, box: /^30-Day Compliance/, t: R('^#N$'), to: () => ['c:#share'] },
  { at: /ov-ts$/, box: /^30-Day Compliance/, t: R('on #N of #N scored nights · #N recorded of #N calendar'), to: ['c:#kept', 'c:#scored', 'c:#nights', 'c:#span'] },
  { at: /ov-tv$/, box: /^Usage Trend/, t: R('^#N$'), to: ['j:' + X + 'usageHours.trend.slopePerDay'] },
  { at: /ov-ts$/, box: /^Usage Trend/, t: R('^#N nights? over #N calendar'), none: 'nights in the trend of seven nights' },
  { at: /ov-tv$/, box: /^AHI, /, t: R('^#N ± #N$'), to: (x, m, T, g) => (g === 1 ? ['c:#ahiMean', 'j:' + X + 'residualAHI.central.mean'] : ['j:' + X + 'residualAHI.central.sd']) },
  { at: /ov-tl$/, t: R('^AHI, #N Nights'), to: ['c:#ahiN'] },
  { at: /ov-ts$/, box: /^AHI, /, t: R('^over #N mask-on hours'), to: ['c:#ahiHours'] },
  { at: /ov-tv$/, box: /^Pulse \|/, t: R('^#N$'), none: 'median pulse of the oximeter' },
  { at: /ov-tv$/, box: /^Oximeter Coverage/, t: R('^#N$'), to: () => ['j:' + CUR.k + '.' + O + 'coverage*100~2'] },
  { at: /ov-tv$/, box: /^(Mask Airflow Coverage|Pressure Coverage|Leak Coverage|Flat Runs in the Airflow|Sessions Read) \|/, t: R('^#N$'), none: 'signal quality fact of one channel' },
  { at: /ov-ts$/, box: /^Sessions Read/, t: R('^of #N, mask'), to: f('recording.sessionCount') },
  { at: /ov-tv$/, t: R('^#N$'), to: (x) => both(NAME[title(x)] ?? '#no name for ' + title(x)) },
  { at: /ov-ts$/, t: R('over #N h the event lane scored'), to: f(M + 'eveObservedHours') },
  { at: /ov-ts$/, box: /^Usage Hours/, t: R('(?:^|· )#N sessions?,'), to: f('recording.sessionCount') },
  { at: /ov-ts$/, box: /^Usage Hours/, t: R('^#N h recorded'), to: f('recording.therapyHours') },
  { at: /ov-ts$/, t: R('^95th percentile #N$'), to: f(M + 'p95Pressure') },
  { at: /ov-ts$/, t: R('· #N h (?:mask-on|of leak data)'), to: f(M + 'leakMaskOnHours') },
  { at: /ov-ts$/, box: /^Breath Rate/, t: R('^over #N of #N min mask-on'), to: (x, m, T, g) => ['j:' + CUR.k + '.' + M + (g === 1 ? 'breathMaskOnSec*0.0166666667~0' : 'usageHours*60~3')] },
  { at: /ov-ts$/, box: /^Periodic Breathing/, t: R('· #N stretch(?:es)?, (.*)$'), to: ['j:#pb|n', 'j:#pb|t'] },
  { at: /ov-ts$/, box: /^(Mean SpO₂|Pulse)/, t: R('(?:over|from) #N session'), to: ['j:#oxiN'] },
  { at: /ov-t[sl]$/, skip: 'unit, method or limit' },
  // ── the counts of the night ──
  { at: /tl-counts>ul>li>a>b$/, box: /central apneas?$/, t: R('^#N$'), to: ['j:#nev|CA'] },
  { at: /tl-counts>ul>li>a>b$/, box: /obstructive apneas?$/, t: R('^#N$'), to: ['j:#nev|OA'] },
  { at: /tl-counts>ul>li>a>b$/, box: /hypopneas?$/, t: R('^#N$'), to: ['j:#nev|H'] },
  { at: /tl-counts>ul>li>a>b$/, box: /oxygen dips?$/, t: R('^#N$'), to: () => ['j:#nev|dip', 'j:#oxi|' + CUR.k + '|sum|desatCount'] },
  { at: /tl-counts>ul>li>a>b$/, box: /scored events?$/, t: R('^#N$'), to: ['j:#nev|scored'] },
  { at: /tl-counts>ul>li>a>b$/, box: /between the sessions$/, t: R('^#N min$'), to: ['j:#gapSum'] },
  { at: /tl-counts>ul>li>a>b$/, box: /with the mask off$/, t: R('^#N$'), to: f(M + 'nEventsOffMaskOn') },
  { at: /tl-counts>ul>li>a>b$/, box: /unknown marks? of/, t: R('^#N$'), to: f(M + 'nAnnotationsUnknown') },
  { at: /tl-counts>ul>li>a>b$/, box: /left out as artifact$/, t: R('^#N$'), to: f(O + 'artifactCount') },
  { at: /tl-counts>ul>li>a>b$/, box: /change of level$/, t: R('^#N$'), to: f(O + 'levelChangeCount') },
  { at: /tl-counts>ul>li>a>b$/, box: /of the time ha/, t: R('^#N %(?: / #N %)?$'), to: (x, m, T, g) => ['j:' + CUR.k + '.oximetry.' + (g - 1) + '.coverage*100~2'] },
  { at: /tl-counts>ul>li>a>b$/, box: /samples below 90 %$/, t: R('^#N$'), none: 'count of the samples below 90 %' },
  { at: /tl-counts>ul>li>a$/, skip: 'unit, method or limit' },
  // ── the time lines ──
  { at: /#\w\wv-ev\b.*tl-v>b$/, t: /^\w[\w ]* at (\d\d:\d\d)$/, to: (x, m, T) => lastEv(x, T, 'scored', 'hhmm') },
  ...['CA', 'OA', 'H'].map((k) => ({ at: new RegExp('#\\w\\wv-' + k + '\\b.*tl-v>b$'), t: R('^#N s at (\\d\\d:\\d\\d)$'), to: (x, m, T, g) => lastEv(x, T, k, g === 1 ? 'meta.durSec' : 'hhmm') })),
  { at: /#\w\wv-dip\b.*tl-v>b$/, t: /^−(\d[\d.]*) % at (\d\d:\d\d)$/, to: (x, m, T, g) => lastEv(x, T, 'dip', g === 1 ? 'meta.depthPct' : 'hhmm') },
  { at: /#\w\wv-dlen\b.*tl-v>b$/, t: R('^#N s at (\\d\\d:\\d\\d)$'), to: (x, m, T, g) => lastEv(x, T, 'dip', g === 1 ? 'meta.durSec' : 'hhmm') },
  { at: /#\w\wv-large\b.*tl-v>b$/, t: R('^#N times?, (.*)$'), to: ['j:#leak|n', 'j:#leak|t'] },
  { at: /#\w\wv-pb\b.*tl-v>b$/, t: R('^#N times?, (.*)$'), to: ['j:#pb|n', 'j:#pb|t'] },
  { at: /tl-word$/, t: R('^Central apnea, #N s$'), to: (x, m, T) => mark(x, T, 'CA', /^Central apnea, /) },
  { at: /tl-word$/, t: R('^Obstructive apnea, #N s$'), to: (x, m, T) => mark(x, T, 'OA', /^Obstructive apnea, /) },
  { at: /tl-word$/, t: R('^Hypopnea, #N s$'), to: (x, m, T) => mark(x, T, 'H', /^Hypopnea, /) },
  { at: /tl-word$/, t: R('^Oxygen dip, #N %$'), to: (x, m, T) => mark(x, T, 'dip', /^Oxygen dip, .*%$/) },
  { at: /tl-word$/, t: R('^Oxygen dip, #N s$'), to: (x, m, T) => mark(x, T, 'dip', /^Oxygen dip, .* s$/) },
  { at: /tl-word$/, t: /^(?:Large leak|Periodic breathing|Mask on), (.*)$/, none: 'length of one stretch' },
  { at: /#\w\wv-(press|epap|leak|rr|tv|mv|fl|sn|pulse)\b.*tl-v(>b)?$/, t: R('^#N$'), none: CURVE },
  { at: /#\w\wv-\w+\.tl-v$/, t: /^(—)$/, none: 'dash of a lane with no value at the blue line' },
  { at: /(tl-b|tl-tag|#\w\wTagb|tl-y>\.[tb]|tl-plot>span|tl-plot>\.tl-2nd|tl-foot>span|tl-note|tl-name>span|tl-name>span>small)$/, skip: 'axis, step or place of a time line' },
  // ── the charts ──
  { at: /cx-fp>\S+>u$/, box: /^Events in Each Hour/, t: R('^#N$'), to: (x, m, T) => [x.t === '—' ? 'j:#hourDash' : 'j:#inHour|ahi|' + barNo(x, T)] },
  { at: /cx-fp>\S+>u$/, box: /^Dips in Each Hour/, t: R('^#N$'), to: (x, m, T) => [x.t === '—' ? 'j:#hourDash' : 'j:#inHour|dip|' + barNo(x, T)] },
  { at: /cx-fp>\S+>u$/, box: /^Mask-on Time of Each Hour/, t: R('^#N$'), none: CURVE },
  { at: /cx-fp>\S+>u$/, box: /^Periodic Breathing/, t: R('^#N$'), to: (x, m, T) => ['j:#series|' + chartDays(x)[barNo(x, T)] + '|periodicBreathingPct'] },
  { at: /cx-fp>\S+>u$/, when: (x) => !!TREND_OF(x), t: R('^#N$'), to: (x, m, T) => nightRefs(chartDays(x)[barNo(x, T)], TREND_OF(x)) },
  {
    at: /cx-fx>\S*(span|odd)$/,
    when: (x) => !!TREND_OF(x),
    t: /^(\d+ \w{3})$/,
    to: (x, m, T) => [
      'j:#chartDay|' + chartDays(x).filter((_, i, l) => i % Math.max(1, Math.ceil(l.length / 9)) === 0)[T.filter((y) => y.own === x.own && y.box === x.box && /cx-fx>\S+$/.test(y.at)).indexOf(x)]
    ]
  },
  { at: /(cx-fy|cx-fx)>\S+$/, skip: 'axis of a chart' },
  { at: /cx-fn$/, box: /^Events in Each Hour/, t: R('^#N events? came with the mask off'), to: f(M + 'nAhiOffMaskOn') },
  { at: /cx-fn$/, box: /^Sessions/, t: R('^#N min: two sessions'), none: 'minutes that two sessions share' },
  { at: /cx-fn$/, box: /^Sessions/, t: R('^#N min\\.$'), to: () => ['j:' + CUR.k + '.recording.offMaskGaps.0.gapMin'] },
  { at: /(cx-none|cx-fn)$/, skip: 'reason, method or limit' },
  { at: /cx-strip>\S+>span$/, t: R('^P50 #N$'), to: f(M + 'medianPressure') },
  { at: /cx-strip>\S+>span$/, t: R('^P95 #N$'), to: f(M + 'p95Pressure') },
  { at: /cx-sx>span$/, skip: 'axis of a chart' },
  { at: /#\w+(Cards|More|Ses)\S*(card-h|st-note)$/, box: /^Sessions/, t: R('^#N in this night'), to: f('recording.sessionCount') },
  { at: /#\w+(Cards|More|Ses)\S*(card-h|st-note)$/, skip: 'name or unit of a chart' },
  // ── the tables ──
  { at: /#homeSes.*th$/, t: /^(S\d+)$/, to: (x) => ['j:#sess|' + sesNo(x) + '|no'] },
  { at: /pill$/, box: /^S\d+ \|/, t: R('#N/#N$'), to: (x, m, T, g) => ['j:' + CUR.k + '.recording.sessions.' + sesNo(x) + '.' + (g === 1 ? 'cutFile.recordsRead' : 'cutFile.numRecords')] },
  { at: /#homeSes.*td$/, col: 1, t: /^(\d\d:\d\d) – (\d\d:\d\d)$/, to: (x, m, T, g) => ['j:#sess|' + sesNo(x) + (g === 1 ? '|start' : '|end')] },
  { at: /#homeSes.*td$/, col: 2, t: R('^#N h$'), to: (x) => ['j:' + CUR.k + '.recording.sessions.' + sesNo(x) + '.usageHours'] },
  { at: /#homeSes.*td$/, col: 3, t: /^(—)$/, to: (x) => ['j:' + CUR.k + '.recording.sessions.' + sesNo(x) + '.mode'] },
  { at: /#homeSes.*td$/, col: 4, t: R('^#N$'), to: (x) => ['j:#sessEv|' + sesNo(x)] },
  { at: /#homeSes.*td$/, col: 5, t: R('^#N(?: min)?$'), none: 'minutes with the mask off inside a session' },
  { at: /#nyMore.*th$/, t: /^(\d{4}-\d\d-\d\d)$/, to: (x, m) => ['c:' + m[1] + '|Date'] },
  ...[1, 2, 3, 4, 5].map((c) => ({ at: /#nyMore.*td$/, col: c, t: R('^#N(?: h| %| /hr)?$'), to: (x) => nightRefs(x.row, COL[c]) })),
  { at: /#homeSum.*td$/, row: /^Mask time/, t: R('^#N hours'), to: f(M + 'usageHours') },
  { at: /#homeSum.*td$/, row: /^Mask time/, t: R('^#N (?:min|seconds?|h) the mask was off'), none: 'minutes with the mask off inside a session' },
  { at: /#homeSum.*td$/, row: /^Breathing/, t: R('^#N events'), to: f(M + 'residualAHI') },
  { at: /#homeSum.*td$/, row: /^Pressure/, t: R('^#N cmH₂O'), to: f(M + 'medianPressure') },
  { at: /#homeSum.*td$/, row: /^Leak/, t: R('^#N % of the time'), to: f(M + 'largeLeakPct') },
  { at: /#homeSum.*td$/, row: /^Oxygen/, t: R('^#N times'), to: f(O + 'odi') },
  { at: /#homeSum.*td$/, skip: 'method or limit' },
  { at: /#evMore.*cx-rd$/, t: R('^#N /hr and ODI'), to: f(M + 'residualAHI') },
  { at: /#evMore.*cx-rd$/, t: R('^#N /hr\\. '), to: f(O + 'odi') },
  { at: /#evMore.*cx-rd$/, t: R('^#N % of the time'), to: f(M + 'largeLeakPct') },
  { at: /cx-rd$/, skip: 'method or limit' },
  // ── the recorded time in parts ──
  { at: /fm-say>b$/, t: /^(.*)$/, to: (x, m, T) => [T.filter((y) => y.at === x.at && y.box === x.box).indexOf(x) ? 'j:#recText' : 'j:#onText'] },
  { at: /fm-parts\S*td$/, row: /^Mask on/, col: 1, t: /^(.*)$/, to: ['j:#onText'] },
  { at: /fm-parts\S*td$/, t: R('#N(?: \\w+)?(?: #N min)?$'), none: 'part of the recorded time' },
  { at: /fm-(ax>span|say)$/, skip: 'axis of a chart' },
  // ── the header and the hero ──
  { at: /nh-date$/, t: /^(\d{4}-\d\d-\d\d)$/, to: () => both('#day') },
  { at: /nh-date>span$/, t: R('(?:latest of|review mode ·) #N nights?'), to: () => (CUR.exp.c ? ['c:#nights'] : ['j:#nights']) },
  { at: /#status/, t: R('(?:Loaded|review mode —) #N nights?'), to: () => (CUR.exp.c ? ['c:#nights'] : ['j:#nights']) },
  { at: /nh-meta$/, t: /^(\d\d:\d\d) start/, to: () => ['j:#hhmm|' + CUR.k] },
  { at: /(nh-meta|readiness-date-badge)$/, t: R('(?:· |^)#N h recorded'), to: f('recording.therapyHours') },
  { at: /nh-meta$/, t: R('^#N h mask on'), to: f(M + 'usageHours') },
  { at: /(nh-meta|readiness-date-badge)$/, t: R('#N sessions?$'), to: f('recording.sessionCount') },
  { at: /readiness-date-badge$/, t: /^(\d{4}-\d\d-\d\d)/, to: () => both('#day') },
  { at: /readiness-score$/, t: R('^#N$'), to: f(M + 'residualAHI') },
  { at: /rs-val$/, t: R('^#N(?: h|%|/h)?$'), to: named },
  { at: /readiness-zone-chip$/, t: R('^Periodic breathing #N%$'), to: f(M + 'periodicBreathingPct') },
  { at: /readiness-zone-chip$/, t: R('^OA #N'), to: f(M + 'obstructiveIndex') },
  { at: /readiness-zone-chip$/, t: R('^CA #N/h'), to: f(M + 'centralIndex') },
  { at: /readiness-note$/, t: R('^Residual AHI reads #N/hr over #N h the event lane scored'), to: f(M + 'residualAHI', M + 'eveObservedHours') },
  { at: /readiness-note$/, t: R('states #N h of mask-on'), to: f(M + 'usageHours') },
  { at: /readiness-note$/, t: R('^Residual AHI #N/hr, but large leak is #N%'), to: f(M + 'residualAHI', M + 'largeLeakPct') },
  { at: /(readiness-note|readiness-zone-chip)$/, skip: 'limit of a rule' },
  { t: R('pooled over #N sessions'), to: ['j:#oxiN'] },
  { at: /m-sub$/, t: R('from #N session medians'), to: ['j:#oxiN'] },
  { at: /card-sub$/, t: R('^#N% / #N% coverage by session'), to: (x, m, T, g) => ['j:' + CUR.k + '.oximetry.' + (g - 1) + '.coverage*100~2'] },
  // ── the signal quality ──
  { id: 'sqi', at: /q-val$/, box: /\| Mean SQI \|/, t: R('^#N$'), to: j('quality.sqi') },
  { at: /q-val$/, box: /\| Coverage \| oximetry:spo2/, t: R('^#N$'), to: () => ['j:' + CUR.k + '.' + O + 'coverage*100~2'] },
  { at: /q-val$/, box: /\| Epoch population \| airflow:leak/, t: R('^#N$'), to: j(M + 'leakObservedSessions') },
  { at: /q-val$/, box: /\| Epoch population \| pressure:delivered/, t: R('^#N$'), to: j(M + 'pressureObservedSessions') },
  {
    id: 'fact',
    at: /q-val$/,
    box: /\| (Coverage|Epoch population|Flatline share|Rail census) \| (airflow:flow|airflow:leak|pressure:delivered|oximetry:spo2|oximetry:pulse) \|/,
    t: R('^#N$'),
    none: FACT
  },
  { at: /mini-sub$/, t: R('· #N channels? · #N channels? holds? no card · #N of the #N facts'), none: 'count of the channels and facts of the card' },
  { at: /sq-col-why$/, t: R('^#N of the #N facts'), none: 'count of the channels and facts of the card' },
  { at: /mini-sub$/, t: R('^#N listed · #N read · #N absent'), none: SIDE },
  { at: /summary$/, t: R('^#N absent'), none: SIDE },
  // ── the tiles ──
  { at: /kpi-val$/, box: /\| Nights$/, t: R('^#N$'), to: () => ['c:#nights'] },
  { at: /kpi-val$/, box: /30-Day Compliance/, t: R('^#N$'), to: () => ['c:#share'] },
  { at: /kpi-sub$/, box: /30-Day Compliance/, t: R('on #N of #N scored nights · #N recorded of #N calendar'), to: ['c:#kept', 'c:#scored', 'c:#nights', 'c:#span'] },
  { at: /kpi-val$/, box: /Usage trend/, t: R('^#N$'), to: ['j:' + X + 'usageHours.trend.slopePerDay'] },
  { at: /kpi-sub$/, box: /Usage trend/, t: R('^#N nights? over #N calendar'), none: 'nights in the trend of seven nights' },
  { at: /kpi-val$/, box: /\| AHI \d+-night/, t: R('^#N$'), to: ['c:#ahiMean', 'j:' + X + 'residualAHI.central.mean'] },
  { at: /kpi-u$/, box: /\| AHI \d+-night/, t: R('^±#N$'), to: ['j:' + X + 'residualAHI.central.sd'] },
  { at: /kpi-label$/, t: R('^AHI #N-night'), to: ['c:#ahiN'] },
  { at: /kpi-sub$/, box: /\| AHI \d+-night/, t: R('^over #N mask-on hours'), to: ['c:#ahiHours'] },
  { at: /kpi-sub$/, box: /\| AHI \d+-night/, t: R('· #N nights? unweighed'), none: 'nights with no weight', idle: 'each made-up night has its mask-on hours' },
  { at: /m-val$/, box: /\| bpm \| Pulse(?: \||$)/, t: R('^#N$'), none: 'median pulse of the oximeter' },
  { at: /m-val$/, box: /\| bpm \| Pulse(?: \||$)/, t: /^(—)$/, none: 'median pulse of the oximeter' },
  { id: 'tile', at: /(kpi-val|kpi-val>span|m-val)$/, not: /xn-block/, t: R('^#N$'), to: named },
  { at: /kpi-sub$/, t: R('over #N h the event lane scored'), to: f(M + 'eveObservedHours') },
  { t: R('(?<![\\d.])#N apneas? or hypopneas? events? off the mask'), to: f(M + 'nAhiOffMaskOn') },
  { t: R('(?<![\\d.])#N apnea or hypopnea events? off the mask'), to: f(M + 'nAhiOffMaskOn') },
  { at: /kpi-sub$/, box: /Usage Hours/, t: R('^#N sessions?'), to: f('recording.sessionCount') },
  { at: /kpi-sub$/, box: /Usage Hours/, t: R('^#N h recorded'), to: f('recording.therapyHours') },
  { at: /kpi-sub$/, t: R('p95 #N$'), to: f(M + 'p95Pressure') },
  { at: /kpi-sub$/, box: /Median Pressure/, t: /^(.+?)(?= · p95)/, to: f('recording.sessions.0.mode') },
  { at: /kpi-sub$/, t: R('^median #N L/min'), to: f(M + 'medianLeak') },
  { t: R('#N of #N sessions? carried a leak lane'), to: f(M + 'leakObservedSessions', 'recording.sessionCount') },
  { at: /(m-sub|kpi-sub)$/, box: /Leak/, t: R('· #N h mask-on$'), to: f(M + 'leakMaskOnHours') },
  { t: R('#N of #N sessions? unmeasured'), none: 'count of the sessions that a value leaves out' },
  { at: /m-sub$/, box: /Breath Rate/, t: R('^over #N of #N min mask-on'), to: (x, m, T, g) => ['j:' + CUR.k + '.' + M + (g === 1 ? 'breathMaskOnSec*0.0166666667~0' : 'usageHours*60~3')] },
  // ── the notes of the cards ──
  { at: /legend-row$/, t: R('^#N events? fell outside'), to: f(M + 'nEventsOffMaskOn') },
  { at: /legend-row$/, t: R('^#N annotations? ha'), to: f(M + 'nAnnotationsUnknown') },
  { at: /qc-note>b$/, t: R('^#N desaturations? self-gated'), to: j(O + 'artifactCount') },
  { at: /qc-note>b$/, t: R('^#N removed as a change of level'), to: j(O + 'levelChangeCount') },
  { at: /card-sub$/, t: R('^#N% coverage'), to: () => ['j:' + CUR.k + '.' + O + 'coverage*100~2'] },
  { at: /cross-b>b$/, before: 'Residual AHI', t: R('^#N/hr$'), to: f(M + 'residualAHI') },
  { at: /cross-b>b$/, before: 'vs ODI', t: R('^#N/hr$'), to: f(O + 'odi') },
  // ── the sessions ──
  { at: /card-sub$/, box: /^Sessions/, t: R('^#N tonight'), to: f('recording.sessionCount') },
  { at: /sess-tag$/, t: /^(S\d+)$/, to: se('#no') },
  { at: /sess-clock$/, not: /sess-list/, t: /^(\d\d:\d\d) → (\d\d:\d\d)$/, to: se('#start', '#end') },
  { at: /sess-meta$/, not: /sess-list/, t: R('^#N min'), to: se('durMin') },
  { at: /sess-meta$/, not: /sess-list/, t: R('^#N h ·'), to: se('usageHours') },
  { at: /sess-meta$/, not: /sess-list/, t: /· (—)$/, to: se('mode') },
  { at: /sess-ev$/, not: /sess-list/, t: R('^#N events?'), to: (x, m, T) => ['j:#sessEv|' + count(x, T, /sess-tag$/)] },
  { at: /sess-ev>\.pill$/, t: R('#N/#N$'), to: se('cutFile.recordsRead', 'cutFile.numRecords') },
  { at: /sess-gap$/, t: R('^#N min inside this session'), none: 'minutes with the mask off inside a session' },
  { at: /sess-gap$/, t: R('^#N min · two sessions'), none: 'minutes that two sessions share' },
  { at: /sess-gap$/, t: R('^#N min before'), to: (x, m, T) => ['j:' + CUR.k + '.recording.offMaskGaps.' + count(x, T, /sess-tag$/) + '.gapMin'] },
  // ── the full table ──
  { at: /fmt-v$/, row: /^Night start/, t: /^(\d{4}-\d\d-\d\d) (\d\d:\d\d)$/, to: (x, m, T, g) => (g === 1 ? both('#day') : ['j:#hhmm|' + CUR.k]) },
  { at: /fmt-v$/, row: /^Source/, skip: 'name of the machine' },
  { id: 'table', at: /fmt-v$/, t: R('^#N$'), to: row },
  { at: /fmt-note$/, row: /^Residual AHI/, t: R('/ #N h the event lane'), to: f(M + 'eveObservedHours') },
  { at: /fmt-note$/, row: /^Residual AHI/, t: R('/ #N h mask-on'), to: f(M + 'usageHours') },
  { at: /fmt-note$/, row: /^Large Leak/, t: R('over #N h mask-on'), to: f(M + 'leakMaskOnHours') },
  { at: /fmt-note$/, row: /^Sessions/, t: R('^#N off-mask gap'), to: () => ['j:#len|' + CUR.k + '.recording.offMaskGaps'] },
  // ── the events ──
  { at: /card-sub$/, box: /^Ganglior/, t: R('^#N events'), to: () => ['j:#len|' + CUR.k + '.ganglior_events'] },
  { at: /evt-t$/, t: /^(\d\d:\d\d:\d\d)$/, to: ev('t') },
  { at: /evt-conf$/, t: R('^conf #N'), to: ev('conf') },
  { at: /evt-conf$/, t: R('^sqi #N'), to: ev('sqi') },
  { at: /evt-meta$/, t: R('(?<![\\d.])#Ns(?= ·|$)'), to: ev('meta.durSec') },
  { at: /evt-meta$/, t: /· −(\d[\d.]*)%$/, to: ev('meta.depthPct') },
  { at: /evt-meta$/, t: R('^#N% of session'), to: ev('meta.pctSession') },
  // ── several nights ──
  { at: /card-sub$/, box: /^Longitudinal/, t: R('^#N nights'), to: ['c:#nights'] },
  { at: /trend-mean$/, t: R('^#N$'), to: (x) => ['j:' + X + (TREND[Object.keys(TREND).find((l) => String(x.before).endsWith(l))] || '?') + '.central.mean'] },
  { at: /sess-list>\.sess-row>\.sess-clock$/, t: /^(\d{4}-\d\d-\d\d)$/, to: (x, m) => ['c:' + m[1] + '|Date'] },
  { at: /sess-list>\.sess-row>\.sess-meta$/, t: R('^#N h · #N sessions?$'), to: list('Mask-on h', 'Sessions') },
  { at: /sess-list>\.sess-row>\.sess-ev$/, t: R('^AHI #N'), to: list('Residual AHI (/hr)') },
  { at: /sess-list>\.sess-row>\.sess-ev$/, t: R('^leak #N(?:%|(?= ·))'), to: list('Large Leak (%)') },
  {
    at: /sess-list>\.sess-row>\.sess-ev$/,
    t: R('of #N h ·'),
    to: (x, m, T) => {
      const d = rowDay(x, T),
        i = CUR.nights.findIndex((n) => day(n.recording.startEpochMs) === d);
      return [i < 0 ? 'j:#no night ' + d : 'j:n' + i + '.' + M + 'leakMaskOnHours'];
    }
  },
  // ── a node export of another app ──
  { at: /xn-ov$/, t: R('^#N% overlap'), to: j('crossNode.borrowedOximetry.overlapPct') },
  { at: /m-val$/, box: /^[^|]*\| \/hr \| ODI/, t: R('^#N$'), to: j('crossNode.borrowedOximetry.odi') },
  { at: /m-val$/, box: /\| T90 \|/, t: R('^#N$'), to: j('crossNode.borrowedOximetry.t90') },
  { at: /m-val$/, box: /\| SpO₂ Nadir \|/, t: R('^#N$'), to: j('crossNode.borrowedOximetry.nadir') },
  { at: /m-val$/, box: /\| Mean SpO₂ \|/, t: R('^#N$'), to: j('crossNode.borrowedOximetry.mean') },
  { at: /xn-conc$/, t: R('^#N ↔ external ODI'), to: f(M + 'residualAHI') },
  { at: /xn-conc$/, t: R('^#N:'), to: j('crossNode.borrowedOximetry.odi') },
  { at: /xn-note$/, t: R('^It covers #N% of this night'), to: j('crossNode.autonomicCorroboration.overlapPct') },
  { at: /xn-note$/, t: /the limit is \d+%/, skip: 'limit of a rule' },
  { at: /xn-note$/, t: /record of (\d{4}-\d\d-\d\d) (\d\d:\d\d)/, to: (x, m, T, g) => (g === 1 ? both('#day') : ['j:#hhmm|' + CUR.k]) },
  // ── two flow files side by side ──
  { at: /#comparatorHost/, t: R('^n = #N min overlap'), none: 'result of the compare card' },
  { at: /#comparatorHost/, t: R('live start #N s after'), none: 'result of the compare card' },
  { at: /#comparatorHost/, t: R('correlation inside ±5 s is #N\\.(?= )'), none: 'result of the compare card' },
  { at: /#comparatorHost/, t: R('covers ±#N s'), none: 'result of the compare card' },
  { at: /#comparatorHost/, skip: 'limit of a rule' },
  // ── no result ──
  { at: /app-title|subhead|fk>|privacy|\.dxl/, skip: 'version, license or source' },
  { at: /(tr>td|td>span|tr>th)$/, skip: 'unit, reference range or status' },
  { at: /fmt-(m|note|sec>td)$/, skip: 'name of a row, or its method' },
  { at: /(m-label|kpi-label)$/, skip: 'name of a value' },
  { at: /(kpi-sub|m-sub|card-sub|legend-row>span)$/, skip: 'unit, method or limit' },
  { at: /q-sub$|sq-|q-note/, skip: 'name of a channel or a method' },
  { at: /(qc-note|qc-empty>div|xn-note|cross-b|nh-meta)$/, skip: 'name of a value' }
];
/* The page of a loaded export has the summary of the last look. */
export const reviewRules = [
  { at: /nh-date$/, t: /^(\d{4}-\d\d-\d\d) to (\d{4}-\d\d-\d\d)$/, to: ['j:#edge|first', 'j:#edge|last'] },
  { at: /ccl-sub$/, t: R('^(\\d{4}-\\d\\d-\\d\\d) · #N h therapy · #N nights?$'), to: ['j:#edge|last', 'j:#total', 'j:#nights'] },
  { at: /ccl-sub$/, t: R('^(\\d{4}-\\d\\d-\\d\\d) → (\\d{4}-\\d\\d-\\d\\d) · #N h therapy total · #N nights?$'), to: ['j:#edge|first', 'j:#edge|last', 'j:#total', 'j:#nights'] },
  { at: /ccl-impression$/, t: R('residual AHI #N/hr'), to: f(M + 'residualAHI') },
  { at: /ccl-impression$/, t: R('^Large-leak #N% of therapy'), to: f(M + 'largeLeakPct') },
  { at: /ccl-impression$/, t: R('^Therapy #N h mask-on'), to: f(M + 'usageHours') },
  { at: /ccl-impression$/, skip: 'limit of a rule' },
  { at: /ccl-sec$/, t: /latest night \((\d{4}-\d\d-\d\d)\)/, to: ['j:#edge|last'] },
  {
    at: /k-val$/,
    t: R('^#N(?:/hr|%| h)?$'),
    to: (x) => {
      const l = Object.keys(NAME)
        .filter((l) => String(x.before).endsWith(l))
        .sort((a, b) => b.length - a.length)[0];
      return l ? both(NAME[l]) : ['j:#no name for ' + x.before];
    }
  },
  { at: /k-note$/, t: R('^#N$'), to: f(M + 'p95Pressure') },
  { at: /k-note$/, t: R('^#N L/min · #N h mask-on$'), to: f(M + 'medianLeak', M + 'leakMaskOnHours') },
  { at: /k-(note|lab)$/, skip: 'unit, target or name of a value' },
  { at: /ccl-ev-t$/, t: /^(\d\d:\d\d:\d\d)$/, to: ev('t') },
  { at: /ccl-ev-t$/, t: /^(\d\d-\d\d) (\d\d:\d\d:\d\d)$/, to: (x, m, T, g) => (g === 1 ? ['j:#evDay|' + count(x, T, /ccl-ev-t$/)] : ['j:#ev|' + count(x, T, /ccl-ev-t$/) + '|t']) },
  { at: /ccl-ev-conf$/, t: R('^conf #N$'), to: ev('conf') },
  { at: /ccl-ev-meta$/, t: R('longest #Ns$'), to: ev('meta.longestSec') },
  { at: /ccl-ev-meta$/, t: R('p95 #N L/min'), to: ev('meta.p95Lpm') },
  { at: /ccl-ev-meta$/, t: R('^#N% of session'), to: ev('meta.pctSession') },
  { at: /ccl-ev-meta$/, t: /^−(\d[\d.]*)%/, to: ev('meta.depthPct') },
  { at: /ccl-ev-meta$/, t: R('nadir #N%'), to: ev('meta.nadir') },
  { at: /ccl-ev-meta$/, t: R('(?<![\\d.])#Ns(?= ·|$)'), to: ev('meta.durSec') },
  { at: /ccl-ev-meta$/, t: R('^\\d+s · #N%$'), to: ev('meta.pct') },
  { at: /ccl-tlmore$/, t: R('^\\+ #N more · #N events total \\(#N apnea'), to: ['j:#evMore', 'j:#evLen', 'j:#evApnea'] },
  { at: /(crb-meta|ccl-prov|ccl-disc)/, t: /(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)/, to: ['o:#provTime'] },
  { at: /(crb-meta|ccl-prov|ccl-disc)/, skip: 'version or time of the export' },
  ...rules
];
export const META = /(^|\.)(schema|kernel|fmtVersion|recording\.(startEpochMs|dateAnchorMs))(\.|$)|\.(thresholdLpm)$|tMs$|EpochMs$|T0Ms$|t0Ms$|EpochSec$/;
export const EXPORTS = { json: 'JSON', csv: 'summary CSV' };
