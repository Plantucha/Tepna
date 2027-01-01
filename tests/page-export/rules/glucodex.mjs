// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The table of names of GlucoDex: which export field holds each number of the page. Page of origin/main fe34635008.
import { csvRows, dig } from '../compare.mjs';
const N = '([-−+]?\\d[\\d,]*(?:\\.\\d+)?|[—–])';
const R = (s, f = '') => new RegExp(s.replaceAll('#N', N), f);
const sum = (v) => (v.includes(undefined) ? undefined : v.includes(null) ? null : +v.reduce((a, b) => a + b, 0).toFixed(1));
const iso = (ms) => new Date(ms).toISOString(),
  MON = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const WD = 'Sun Mon Tue Wed Thu Fri Sat'.split(' ');
const mday = (ms) => `${WD[new Date(ms).getUTCDay()]} ${new Date(ms).getUTCDate()} ${MON[new Date(ms).getUTCMonth()]}`,
  ymd = (d) => {
    const [y, m, q] = d.split('-').map(Number);
    return Date.UTC(y, m - 1, q);
  };
const G = 'glycemic.',
  T = G + 'timeInRanges.',
  V = 'variability.',
  D = V + 'byDaypart.',
  Q = 'quality.',
  PT = 'patterns.',
  F = 'fusion.',
  M = F + 'morphology.',
  Z = 'personalization.';
const MG = '*0.0555082417'; // mg/dL to mmol/L, 1/18.0156 (the page: GluDisp)

/** CSV row → the field of its Value cell in the JSON. `!` marks a glucose value, which follows the unit of the page. */
export const ROW = {
  'Active duration': 'recording.durationDaysActive',
  'Sensor active': Q + 'sensorActivePct',
  'Compression flagged': Q + 'compressionLowMin',
  'Data confidence': Q + 'dataQualityConfidence',
  Readings: 'recording.readings',
  'Mean glucose': '!' + G + 'mean',
  GMI: G + 'gmi',
  'Est. HbA1c': G + 'estA1c',
  SD: '!' + G + 'sd',
  CV: G + 'cv',
  'TIR 70–180': T + 'tir_70to180',
  'TITR 70–140': G + 'timeInTightRange_70to140',
  'TBR 54–69': T + 'tbr1_54to69',
  'TBR <54': T + 'tbr2_under54',
  'TAR 181–250': T + 'tar1_181to250',
  'TAR >250': T + 'tar2_over250',
  MAGE: '!' + V + 'mage',
  'CONGA-1h': '!' + V + 'conga1h',
  'CONGA-2h': '!' + V + 'conga2h',
  'CONGA-4h': '!' + V + 'conga4h',
  MODD: '!' + V + 'modd',
  GVP: V + 'gvp',
  'CV · overnight': D + 'overnightCV',
  'CV · morning': D + 'morningCV',
  'CV · afternoon': D + 'afternoonCV',
  'CV · evening': D + 'eveningCV',
  'J-index': V + 'jIndex',
  MAG: '!' + V + 'mag',
  GRADE: V + 'grade.score',
  ADRR: V + 'adrr',
  LBGI: V + 'lbgi',
  HBGI: V + 'hbgi',
  'Nocturnal hypos': '#len|' + PT + 'nocturnalHypos',
  Excursions: '#len|' + PT + 'excursions',
  'Stability score': Z + 'glycemicStabilityScore',
  'Autonomic risk': F + 'autonomicRiskVector.score',
  'bσ(lnRMSSD) slope': F + 'ecgInputs.sigma_lnRMSSD_slope',
  'Glycemic variability': F + 'glycemicVariabilityScore',
  'QTc (ECGDex)': M + 'qtcMs',
  '→ nocturnal_glucose_risk': F + 'producerSide.nocturnalGlucoseRisk',
  '→ glucose_autonomic_correlation': F + 'producerSide.glucoseAutonomicCorrelation'
};
/** The page shows the names of the cards, and the CSV keeps its own names (`SHOWN` in glucodex-pages-render.js). */
const CSVNAME = {
  'Night glucose risk': '→ nocturnal_glucose_risk',
  'Glucose and heart correlation': '→ glucose_autonomic_correlation',
  'Fast rises': 'Excursions',
  'Lows at night': 'Nocturnal hypos',
  'Pressure lows': 'Compression flagged',
  'Morning rise': 'Dawn phenomenon',
  'Spread of 1 h changes': 'CONGA-1h',
  'Spread of 2 h changes': 'CONGA-2h',
  'Spread of 4 h changes': 'CONGA-4h',
  'Glucose swing score': 'Glycemic variability'
};
const bare = (r) => {
  const b = r.replace(/^GMI \(.*$/, 'GMI').replace(/^— (.*) —$/, '$1');
  return CSVNAME[b] ?? b;
};

const DAY = 864e5;
const ok = (c) => c.v != null && c.f === 0;
/** The stretches with no reading, from the cells of the export. */
const gapsOf = (raw) => {
  const step = (raw.recording.cadenceMin || 5) * 6e4,
    out = [];
  for (const c of raw.timeseries.cells) {
    if (c.f !== 2 && c.f !== 4) continue;
    const l = out.at(-1);
    if (l && Math.abs(l.b - c.tMs) < 1000) l.b += step;
    else out.push({ a: c.tMs, b: c.tMs + step });
  }
  return out
    .sort((x, y) => y.b - y.a - (x.b - x.a))
    .slice(0, 12)
    .sort((x, y) => x.a - y.a)
    .map((g) => ({ ...g, h: +((g.b - g.a) / 36e5).toFixed(1) }));
};
let CUR = null; // the exports of the state in work
export function exportsOf(files) {
  const raw = JSON.parse(files.json),
    also = new Set(),
    use = (p) => also.add('j:' + p),
    rows = files.csv ? csvRows(files.csv) : null,
    cells = files.clean ? csvRows(files.clean).slice(1) : null;
  const evs = raw.ganglior_events || [],
    sess = raw.quality?.sensorSessions || [],
    days = raw.timeseries?.perDay || [],
    C = raw.timeseries?.cells || [],
    cadMs = (raw.recording?.cadenceMin || 5) * 6e4;
  const at = (list, i, p) => {
    use(list + '.*.' + p);
    return dig(raw, list)?.[+i] === undefined ? undefined : dig(dig(raw, list)[+i], p);
  };
  const d0 = C.length ? Math.floor(C[0].tMs / DAY) * DAY : null,
    nd = C.length ? Math.max(1, Math.ceil((C.at(-1).tMs + cadMs - d0) / DAY)) : 0;
  const sp = {
    /* the calendar days of the record, day 0 is the day of the first reading */
    nd: () => nd,
    dn: (k) => (+k >= 0 && +k < nd ? mday(d0 + k * DAY) : undefined),
    dy: (k) => new Date(d0 + k * DAY).getUTCFullYear(),
    dw: (k) => new Date(d0 + k * DAY).getUTCDate(),
    dates: () => new Set(C.filter((c) => ok(c)).map((c) => Math.floor(c.tMs / DAY))).size,
    refusedDays: () => nd - days.length,
    dur: (p) => {
      const m = Math.round(dig(raw, p)),
        h = Math.floor((m % 1440) / 60);
      return m >= 1440 ? `${Math.floor(m / 1440)} d ${h} h` : h ? `${h} h ${m % 60} min` : `${m} min`;
    },
    at: (ms) => {
      use('timeseries.cells.*.v');
      const c = C.find((q) => ms >= q.tMs && ms < q.tMs + cadMs);
      return c && ok(c) ? c.v : null;
    },
    /* counted from the cleaned readings, which the same export holds */
    cnt: (k, w) => {
      const v = C.filter((c) => ok(c) && Math.floor((c.tMs - d0) / DAY) === +k).map((c) => c.v);
      return v.filter((x) => (w === 'low' ? x < 70 : x > 180)).length;
    },
    part: (i) => {
      const v = C.filter((c) => ok(c) && Math.floor(((c.tMs % DAY) / 36e5 / 24) * 4) === +i).map((c) => c.v);
      return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
    },
    inDay: (list, k) => {
      const l = dig(raw, list);
      return l == null ? l : l.filter((e) => Math.floor((e.startMs - d0) / DAY) === +k).length;
    },
    minLow: () => {
      use(PT + 'nocturnalHypos.*.min');
      const l = raw.patterns.nocturnalHypos;
      return l?.length ? Math.min(...l.map((x) => x.min)) : null;
    },
    outside: () => {
      const o = raw.quality.outOfRange;
      use(Q + 'outOfRange.below');
      use(Q + 'outOfRange.above');
      return o?.below == null || o.above == null ? null : o.below + o.above;
    },
    hours: (i) => gapsOf(raw)[+i].h,
    dateMs: (p) => {
      const v = dig(raw, p);
      return v == null ? v : mday(v);
    },
    endClock: () => iso(C.at(-1).tMs + cadMs).slice(11, 16),
    len: (p) => {
      const v = dig(raw, p);
      return v === null ? null : v?.length;
    },
    sum: (a, b) => sum([dig(raw, a), dig(raw, b)]),
    of: (list, i, p) => at(list, i, p),
    time: (list, i, p, n) => {
      const v = at(list, i, p);
      return v == null ? v : iso(v).slice(11, 11 + +n);
    },
    date: (list, i, p) => {
      const v = at(list, i, p);
      return v == null ? v : mday(typeof v === 'string' ? ymd(v) : v);
    },
    dateY: (list, i, p) => {
      const v = at(list, i, p);
      return v == null ? v : mday(ymd(v)) + ', ' + v.split('-')[0];
    },
    sessEnd: (i) => {
      const n = sess[+i + 1]?.startEpochMs ?? Infinity,
        a = C.filter((c) => c.tMs >= sess[+i].startEpochMs && c.tMs < n && c.v != null && c.f !== 4);
      use(Q + 'sensorSessions.*.startEpochMs');
      return a.length ? mday(a.at(-1).tMs) : null;
    },
    spread: () => {
      use(Q + 'sensorSessions.*.median');
      const m = sess.map((s) => s.median).filter((x) => x != null);
      return m.length > 1 ? Math.max(...m) - Math.min(...m) : null;
    },
    drift: () => {
      use(Q + 'sensorSessions.*.driftMgdlPerDay');
      const d = sess.map((s) => s.driftMgdlPerDay).filter((x) => x != null);
      return d.length ? Math.max(...d.map(Math.abs)) : null;
    },
    imp: (i) => (i === 'fusion' ? evs.filter((e) => /^(nocturnal_glucose_risk|glucose_autonomic_correlation)$/.test(e.impulse)).length : evs.filter((e) => e.impulse === i).length),
    ev: (i, p) => {
      use('ganglior_events.*.' + p);
      const e = [...evs].sort((a, b) => a.tMs - b.tMs)[+i];
      return e === undefined ? undefined : dig(e, p);
    },
    evDate: (i) => iso([...evs].sort((a, b) => a.tMs - b.tMs)[+i].tMs).slice(0, 10),
    recDay: (w) => {
      const a = raw.recording.startEpochMs,
        z = a + (raw.recording.spanMin - raw.recording.cadenceMin) * 6e4;
      return w === 'y' ? new Date(z).getUTCFullYear() : mday(w === '1' ? z : a);
    },
    evMore: (n) => evs.length - +n,
    daysAll: () => days.length + (raw.timeseries.perDayRefused?.count ?? 0),
    span: (f) => raw.recording.spanMin / +f,
    cellsN: () => Math.round(raw.recording.spanMin / raw.recording.cadenceMin),
    edge: (w, back) => {
      const end = C.at(-1).tMs,
        a = Math.max(C[0].tMs, end - +back * 36e5 + cadMs),
        d = new Date(w === 'end' ? end : a);
      return `${mday(+d)} ${iso(+d).slice(11, 16)}`;
    },
    bmin: (p) => {
      const [h, m] = dig(raw, p) ?? [];
      return h == null ? null : `${h}:${m}`;
    },
    agpFull: () => {
      use('timeseries.agpHourly.*.n');
      return raw.timeseries.agpHourly.filter((q) => q.n >= 10).length;
    },
    agpN: () => raw.timeseries.agpHourly.length,
    /* The time with readings of one day, in units of `u` minutes. The page rounds it down. */
    dayTime: (i, u) => {
      use('timeseries.perDay.*.nMeasured');
      use('timeseries.cadenceMin');
      const n = raw.timeseries.perDay[+i]?.nMeasured;
      return n == null ? null : Math.floor((n * raw.timeseries.cadenceMin) / +u);
    },
    hhmmH: (i) => {
      const h = raw.timeseries.agpHourly[+i].h;
      return `${String(Math.floor(h)).padStart(2, '0')}:${h % 1 ? '30' : '00'}`;
    },
    mealN: () => raw.patterns.excursions.filter((x) => x.annotated).length,
    provTime: () => (raw.schema.provenance?.generated ?? raw.schema.generated).slice(0, 19).replace('T', ' '),
    str: (p, re) => {
      const m = String(dig(raw, p) ?? '').match(new RegExp(re));
      return m ? +m[1] : undefined;
    },
    gmiLab: () => dig(raw, Z + 'gmiVsLabA1c.deltaPct')
  };
  const exp = {
    j: {
      raw,
      also,
      get: (k) => {
        if (k[0] === '#') {
          const [n, ...a] = k.slice(1).split('|');
          if (n === 'no') return undefined;
          if (n === 'none') return null;
          if (!sp[n]) throw Error('no helper ' + n);
          return sp[n](...a);
        }
        return dig(raw, k);
      }
    }
  };
  if (rows) {
    const h = rows[0],
      by = new Map(rows.slice(1).map((r) => [bare(r[0]), r]));
    exp.c = {
      by,
      get: (k) => {
        const [, name, col, nth] = k.match(/^(.*)\|([^|#]*)(?:#(\d+))?$/),
          r = by.get(name),
          i = h.indexOf(col);
        if (!r || i < 0) return undefined;
        const v = (r[i] ?? '').trim();
        if (nth == null) return v;
        const m = [...v.matchAll(/([-−+]?\d[\d,]*(?:\.\d+)?)/g)].map((x) => x[1]);
        return m[+nth] ?? undefined;
      }
    };
  }
  if (cells) {
    const t = new Map(cells.map((r) => [Date.parse(r[0]), r])),
      val = cells.filter((r) => r[2] === 'ok' && r[1] !== '').map((r) => +r[1]);
    exp.k = {
      cells,
      t,
      get: (k) => {
        if (k[0] === '@') {
          const r = t.get(+k.slice(1));
          return r ? (r[1] === '' ? null : r[1]) : undefined;
        }
        return { rows: cells.length, n: val.length, mean: val.reduce((a, b) => a + b, 0) / val.length, min: Math.min(...val), max: Math.max(...val) }[k];
      }
    };
  }
  CUR = { raw, exp, mmol: exp.c ? exp.c.get('Mean glucose|Unit') === 'mmol/L' : false };
  return exp;
}
/** A glucose field in the unit of the page. The JSON always holds mg/dL. */
const u = (p) => p + (CUR.mmol ? MG + '~0' : '');
const ref = (p) => 'j:' + (p[0] === '!' ? u(p.slice(1)) : p);
const j =
  (...ps) =>
  (x, m, T, g) =>
    [].concat(ps[g - 1]).map(ref);
const csvOf = Object.fromEntries(Object.entries(ROW).map(([k, v]) => [v, k]));
/** The JSON field and the CSV cell of the same number. */
const both = (p) => [ref(p), ...(CUR.exp.c && csvOf[p] && CUR.exp.c.by.has(csvOf[p]) ? ['c:' + csvOf[p] + '|Value'] : [])];
const b =
  (...ps) =>
  (x, m, T, g) =>
    both(ps[g - 1]);
/** The place of a text in the list of texts with the same path (and the same card). */
const nth = (x, T, re, k = null) => T.slice(0, T.indexOf(x) + 1).filter((y) => re.test(y.at) && (!k || k(y))).length - 1;
const of = (list, i, p, g) => ['j:' + (g ? u('#of|' + list + '|' + i + '|' + p) : '#of|' + list + '|' + i + '|' + p)];

const NAME = {
  GMI: ROW.GMI,
  'In Range': ROW['TIR 70–180'],
  CV: ROW.CV,
  'Below Range': '#sum|' + T + 'tbr1_54to69|' + T + 'tbr2_under54',
  'Stability Score': ROW['Stability score'],
  'Est. HbA1c': ROW['Est. HbA1c'],
  'QTc (ECGDex)': M + 'qtcMs',
  'Mean glucose': ROW['Mean glucose'],
  'Time in Range': ROW['TIR 70–180'],
  'Tight Range': ROW['TITR 70–140'],
  'Time Below': '#sum|' + T + 'tbr1_54to69|' + T + 'tbr2_under54',
  'Time Above': '#sum|' + T + 'tar1_181to250|' + T + 'tar2_over250',
  SD: ROW.SD,
  MAGE: ROW.MAGE,
  GVP: V + 'gvp',
  MODD: ROW.MODD,
  LBGI: V + 'lbgi',
  HBGI: V + 'hbgi',
  'Dawn rise': '!' + PT + 'dawnPhenomenon.medianRiseMgdl',
  'Nocturnal hypo': ROW['Nocturnal hypos'],
  '% Sensor active': Q + 'sensorActivePct',
  'Sensor active': Q + 'sensorActivePct',
  'GMI vs Lab': '#gmiLab',
  Calibrated: '!' + Z + 'sensorBiasCalibration.appliedOffsetMgdl',
  'Warm-up suppressed': Q + 'warmupMinSuppressed',
  'Compression lows': Q + 'compressionLowMin',
  Sessions: Q + 'sessionCount',
  'Between-session spread': '!#spread',
  'Largest drift': '!#drift',
  'CONGA-1h': ROW['CONGA-1h'],
  'CONGA-2h': ROW['CONGA-2h'],
  'CONGA-4h': ROW['CONGA-4h'],
  'J-index': V + 'jIndex',
  MAG: ROW.MAG,
  GRADE: V + 'grade.score',
  ADRR: V + 'adrr',
  'Total CV': D + 'totalCV',
  'Overnight CV': D + 'overnightCV',
  'Morning CV': D + 'morningCV',
  'Afternoon CV': D + 'afternoonCV',
  'Evening CV': D + 'eveningCV'
};
const named = (x) => {
  const l = (/kpi-val/.test(x.at) ? [bare(x.box.split(' | ')[0]), bare(String(x.before || ''))] : x.box.split(' | ')).find((k) => Object.hasOwn(NAME, k));
  return l ? both(NAME[l]) : ['j:#no name for ' + x.box.slice(0, 40)];
};
const PARTS = ['overnight', 'morning', 'afternoon', 'evening'],
  part = (x) => PARTS.find((p) => x.box.toLowerCase().includes(p));
const TIR = { 'Very High': 'tar2_over250', High: 'tar1_181to250', 'In Range': 'tir_70to180', Low: 'tbr1_54to69', 'Very Low': 'tbr2_under54' };
const T0 = T,
  BAR = Object.values(TIR); // the page prints a share in the bar from 7 % on (glucodex-render.js:870)
const FACT = 'signal quality fact of the channel',
  LIMIT = 'limit, unit or method',
  NORM = 'norm table or profile field',
  SET = 'setting of the page';
/** One number of the full table: the same cell of the CSV, by its place in the cell, and the JSON field when the value has one. */
const COLS = { 1: 'Value', 2: 'Unit', 3: 'Normal Range', 5: 'Notes' };
const cell = (x, m, T, g) => {
  const r = bare(x.row),
    before = x.t.slice(0, m.indices[g][0]),
    k = [...before.matchAll(/([-−+]?\d[\d,]*(?:\.\d+)?)/g)].length,
    alone = x.t === m[g] || /^—$/.test(x.t);
  const out = ['c:' + r + '|' + COLS[x.col] + (alone ? '' : '#' + k)];
  if (/^Fusion/.test(r)) {
    const p = /window by $/.test(before)
      ? F + 'overlapMin'
      : /measured for $/.test(before)
        ? F + 'glucoseCoverage.measuredMin'
        : /measured for \d+ of $/.test(before)
          ? F + 'glucoseCoverage.ecgSpanMin'
          : null;
    if (p) out.push('j:' + p);
  }
  if (x.col === 1 && Object.hasOwn(ROW, r) && (alone || /^[-−+]?\d/.test(x.t))) out.push(ref(ROW[r]));
  const mm = r.match(/^PPGR · (.*)$/);
  if (mm) {
    const i = pat('postprandial').findIndex((q) => q.label === mm[1]);
    const pp = x.col === 1 ? '!peakDeltaMgdl' : null;
    if (pp) out.push(...of(PT + 'postprandial', i, 'peakDeltaMgdl', 1));
  }
  return out;
};
const ppi = (x) => pat('postprandial').findIndex((q) => x.box.startsWith(q.label)),
  pp =
    (...ps) =>
    (x, m, T, g) => {
      const p = ps[g - 1];
      return of(PT + 'postprandial', ppi(x), p.replace('!', ''), p[0] === '!');
    };
const ST = /#patternsBody.*gang-ev>\.ge-t$/,
  isEx = (y) => !/nocturnal_hypo/.test(y.box);
const ex =
  (...ps) =>
  (x, m, T, g) => {
    const p = ps[g - 1],
      i = nth(x, T, ST, isEx);
    return of(PT + 'excursions', i, p.replace('!', ''), p[0] === '!');
  };
const hy =
  (...ps) =>
  (x, m, T, g) => {
    const p = ps[g - 1],
      i = nth(x, T, ST, (y) => !isEx(y));
    return of(PT + 'nocturnalHypos', i, p.replace('!', ''), p[0] === '!');
  };
const GT = /#gangBody.*gang-ev>\.ge-t$/,
  TL = /#glucoReviewCard.*tl-t$/;
const gv =
  (...ps) =>
  (x, m, T, g) => ['j:#of|ganglior_events|' + nth(x, T, GT) + '|' + ps[g - 1]];
const dayRow = (x) => CUR.raw.timeseries.perDay.findIndex((d) => mday(ymd(d.day)) === x.row),
  sessRow = (x) => +x.row.replace('#', '') - 1;
const day = (p, g) => (x) => of('timeseries.perDay', dayRow(x), p, g),
  ses = (p, g) => (x) => of(Q + 'sensorSessions', sessRow(x), p, g);
const nutRow = (x) => CUR.raw.nutrition.perDay.findIndex((d) => mday(ymd(d.date)) === x.row),
  NUT = Object.fromEntries(
    [
      ['Net carbs → mean', 'carbsVsMean'],
      ['Net carbs → TIR', 'carbsVsTIR'],
      ['Net carbs → CV', 'carbsVsCV'],
      ['Net carbs → TAR', 'carbsVsTAR'],
      ['Sugars → mean', 'sugarsVsMean'],
      ['Fiber → TIR', 'fiberVsTIR']
    ].map(([k, v]) => [k, 'nutrition.correlations.' + v])
  );
// ── the pages of the new look ──
const pat = (k) => CUR.raw.patterns[k] || [];
const title = (x) => x.box.split(' | ')[0];
/** The number of a calendar day from its name ("Mon 11 May"), or -1. */
const dayNo = (t) => {
  const n = String(t).replace(/ \d{4}$/, ''),
    get = CUR.exp.j.get,
    nd = CUR.raw.timeseries ? get('#nd') : 0;
  for (let k = 0; k < nd; k++) if (get('#dn|' + k) === n) return k;
  return -1;
};
const dayMs = (k) => Math.floor(CUR.raw.timeseries.cells[0].tMs / DAY) * DAY + k * DAY;
/** The row of a calendar day in `timeseries.perDay`, or -1 when the day has no result. */
const resOf = (k) => CUR.raw.timeseries.perDay.findIndex((d) => ymd(d.day) === dayMs(k));
const lastOf = (x, T, re) => T.slice(0, T.indexOf(x) + 1).findLast((y) => re.test(y.at)),
  one = (T, re) => T.find((y) => re.test(y.at));
const secs = (t) =>
  String(t)
    .split(':')
    .reduce((a, v, i) => a + v * [3600, 60, 1][i], 0);
const selDay = (T) => dayNo(one(T, /gl-pick>b$/)?.t),
  lineSec = (T) => secs(one(T, /#gltlTagb?$/)?.t ?? '');
const dayOf = (k, p, g) => {
  const i = resOf(k);
  return i < 0 ? ['j:#none'] : of('timeseries.perDay', i, p, g);
};
/** The cards of the selected day. `!` marks a glucose value. */
const DAYCARD = { 'Time in range': 'tir', 'Mean glucose': '!mean', Variation: 'cv', 'Time below range': 'tbr', 'Time above range': 'tar', GMI: 'gmi', 'Day covered': 'coveragePct' };
const CARD = {
  'Time in range': ROW['TIR 70–180'],
  'Mean glucose': ROW['Mean glucose'],
  GMI: ROW.GMI,
  'Time below range': '#sum|' + T + 'tbr1_54to69|' + T + 'tbr2_under54',
  'Time above range': '#sum|' + T + 'tar1_181to250|' + T + 'tar2_over250',
  Variation: ROW.CV,
  'Stability Score': ROW['Stability score'],
  'Tight range': ROW['TITR 70–140'],
  'Est. HbA1c (ADAG)': ROW['Est. HbA1c'],
  'Sensor active': ROW['Sensor active'],
  'Size of the swings': ROW.MAGE,
  'Standard deviation': ROW.SD,
  'Day to day': ROW.MODD,
  'Path length': ROW.GVP,
  'Rate of change': ROW.MAG,
  'Spread of 1 h changes': ROW['CONGA-1h'],
  'Spread of 2 h changes': ROW['CONGA-2h'],
  'Spread of 4 h changes': ROW['CONGA-4h'],
  'J-index': ROW['J-index'],
  GRADE: ROW.GRADE,
  'Risk of lows': ROW.LBGI,
  'Risk of highs': ROW.HBGI,
  'Daily risk range': ROW.ADRR,
  'Morning rise': '!' + PT + 'dawnPhenomenon.medianRiseMgdl',
  'Lows at night': ROW['Nocturnal hypos'],
  'Fast rises': ROW.Excursions,
  'Lowest at night': '!#minLow',
  'Slope of heart rate variability': ROW['bσ(lnRMSSD) slope'],
  'Heart-rate surge': F + 'ecgInputs.surgeEscalationPct',
  'Autonomic risk': ROW['Autonomic risk'],
  'Glucose swing score': ROW['Glycemic variability'],
  QTc: ROW['QTc (ECGDex)'],
  'Carbs and mean': 'nutrition.correlations.carbsVsMean',
  'Carbs and range': 'nutrition.correlations.carbsVsTIR',
  'Carbs and CV': 'nutrition.correlations.carbsVsCV',
  'Sugars and mean': 'nutrition.correlations.sugarsVsMean',
  'Fiber and range': 'nutrition.correlations.fiberVsTIR',
  Readings: ROW.Readings,
  Gaps: Q + 'gaps',
  'Data confidence': ROW['Data confidence'],
  'Warm-up': Q + 'warmupMinSuppressed',
  'Pressure lows': ROW['Compression flagged'],
  'Outside the limits': '#outside',
  'Sensor sessions': Q + 'sessionCount',
  'Session difference': '!#spread',
  'Largest drift': '!#drift'
};
const cardOf = (x) => {
  const l = title(x),
    f = CARD[l];
  if (f) return f.startsWith('nutrition.') && !CUR.raw.nutrition ? ['j:#none'] : both(f);
  const m = l.match(/^(Peak|2 h) after (.*)$/);
  if (!m) return ['j:#no name for ' + l];
  const i = pat('postprandial').findIndex((q) => q.label.toLowerCase() === m[2]);
  if (i < 0) return m[2] === 'a meal' ? ['j:#none'] : ['j:#no meal ' + m[2]];
  return of(PT + 'postprandial', i, m[1] === 'Peak' ? 'peakDeltaMgdl' : 'delta2hMgdl', 1);
};
const meal = (x, name = title(x)) => pat('postprandial').findIndex((q) => q.label.toLowerCase() === name.replace(/^(Peak|2 h) after /, '').toLowerCase());
const mealAt =
  (...ps) =>
  (x, m, T, g) =>
    of(PT + 'postprandial', meal(x, x.row || title(x)), ps[g - 1].replace('!', ''), ps[g - 1][0] === '!');

// The bar charts. A chart prints its axis, and then for each bar its value (when the chart prints values) and its key.
const DAYPARTS = ['Night', 'Morning', 'Afternoon', 'Evening'];
const barList = (name) => {
  const nd = CUR.exp.j.get('#nd'),
    every = nd > 31 ? Math.ceil(nd / 8) : nd > 16 ? Math.ceil(nd / 12) : 1,
    half = nd > 9 ? Math.max(2, every) : 1;
  const perDay = (f, o) => ({ list: Array.from({ length: nd }, (_, k) => ({ key: CUR.exp.j.get('#dw|' + k) + (nd > 31 ? ' ' + CUR.exp.j.get('#dn|' + k).slice(-3) : ''), refs: f(k) })), ...o }),
    day = (p, g, o) => perDay((k) => (resOf(k) < 0 ? null : dayOf(k, p, g)), o),
    sess = CUR.raw.quality.sensorSessions || [],
    food = (p) =>
      perDay(
        (k) => {
          const i = (CUR.raw.nutrition?.perDay || []).findIndex((d) => ymd(d.date) === dayMs(k));
          return i < 0 ? null : of('nutrition.perDay', i, p);
        },
        { every: half }
      );
  switch (name) {
    case 'Time in range, each day':
      return day('tir', 0, { top: 100, every: half });
    case 'Mean of each day':
      return day('mean', 1, { every: half });
    case 'Variation (CV) of each day':
      return day('cv', 0, { num: nd <= 16, every });
    case 'Day covered':
      return day('coveragePct', 0, { top: 100, every });
    case 'Morning rise, each day': {
      const l = CUR.raw.patterns.dawnPhenomenon?.perDay || [];
      return perDay(
        (k) => {
          const i = l.findIndex((q) => Math.floor((q.atMs - dayMs(0)) / DAY) === k);
          return i < 0 ? null : of(PT + 'dawnPhenomenon.perDay', i, 'delta', 1);
        },
        { num: nd <= 16, every }
      );
    }
    case 'Fast rises, each day':
      return perDay((k) => (resOf(k) < 0 || CUR.raw.patterns.excursions == null ? null : ['j:#inDay|' + PT + 'excursions|' + k]), { num: nd <= 31, every: half });
    case 'Variation (CV) by part of the day':
      return { num: true, every: 1, list: PARTS.map((p, i) => ({ key: DAYPARTS[i], refs: ['j:' + D + p + 'CV'] })) };
    case 'Mean by part of the day':
      return { num: true, every: 1, list: PARTS.map((_, i) => ({ key: DAYPARTS[i], refs: ['j:' + u('#part|' + i)] })) };
    case 'Back near the start in 3 hours':
      return { num: true, top: 100, every: 1, list: pat('postprandial').map((q, i) => ({ key: q.label, refs: of(PT + 'postprandial', i, 'returnedToBaselinePct') })) };
    case 'Length of each gap': {
      const l = gapsOf(CUR.raw);
      return { num: true, every: 1, list: l.map((q, i) => ({ key: l.length > 6 ? mday(q.a).slice(4) : `${mday(q.a).slice(4)} ${iso(q.a).slice(11, 16)}`, refs: ['j:#hours|' + i] })) };
    }
    case 'Middle value of each session':
      return { num: true, every: 1, list: sess.map((s, i) => ({ key: 'Session ' + s.idx, refs: of(Q + 'sensorSessions', i, 'median', 1) })) };
    case 'Drift of each session':
      return { num: true, every: 1, list: sess.map((s, i) => ({ key: 'Session ' + s.idx, refs: of(Q + 'sensorSessions', i, 'driftMgdlPerDay', 1) })) };
    case 'Net carbs, each day':
      return food('netCarbs');
    case 'Sugars, each day':
      return food('sugars');
    case 'Fiber, each day':
      return food('fiber');
  }
  return null;
};
const valOf = (refs) => {
  const v = refs && CUR.exp.j.get(refs[0].slice(2).split('*')[0]);
  return typeof v === 'number' ? v : null;
};
let CHARTS = new WeakMap();
/** What one text of a bar chart is: 'axis', 'key', or the fields of its value. A text at a wrong place is 'other', and it stays unmatched. */
const token = (x, T) => {
  const c = barList(title(x));
  if (!c) return null;
  let all = CHARTS.get(T);
  if (!all) CHARTS.set(T, (all = new Map()));
  const id = x.at + title(x);
  if (!all.has(id)) {
    const vs = c.list.filter((b) => valOf(b.refs) != null).sort((a, b) => valOf(a.refs) - valOf(b.refs)),
      seq = [c.top || !vs.length || valOf(vs.at(-1).refs) <= 0 ? 'axis' : vs.at(-1).refs, 'axis'];
    if (vs.length && valOf(vs[0].refs) < 0) seq.push(vs[0].refs);
    c.list.forEach((b, i) => {
      if (c.num && valOf(b.refs) != null) seq.push(b.refs);
      if (i % c.every === 0 && /\d/.test(b.key)) seq.push({ key: b.key });
    });
    all.set(id, { seq, texts: T.filter((y) => y.at === x.at && title(y) === title(x)) });
  }
  const { seq, texts } = all.get(id),
    k = seq[texts.indexOf(x)];
  if (k === 'axis') return k;
  if (Array.isArray(k)) return k;
  return k && k.key === x.t ? 'key' : 'other';
};
const SVG = />\.gl-svg>text$/,
  EV = { 'Fast rises': 'glucose_excursion', 'Morning rises': 'dawn_surge', 'Lows at night': 'nocturnal_hypo' };
/** One row of a table of fast rises, of lows at night, by its day and its start. */
const evRow = (list, x, T) => {
  const col0 = T.slice(0, T.indexOf(x) + 1).findLast((y) => y.at.replace(/>a$/, '') === x.at && y.col === 0),
    start = T.slice(T.indexOf(col0)).find((y) => y.col === 1),
    ms = dayMs(dayNo(col0.t)) + secs(start.t) * 1000;
  return pat(list).findIndex((e) => Math.floor(e.startMs / 6e4) === ms / 6e4);
};
const evOf =
  (list, ...ps) =>
  (x, m, T, g) =>
    of(PT + list, evRow(list, x, T), ps[g - 1].replace('!', ''), ps[g - 1][0] === '!');
/** The low that is selected on the page: its day and its start stand in the card. */
const lowOf = (T, p) => {
  const at = T.find((y) => /gl-row>b$/.test(y.at) && /^Selected low/.test(y.box) && y.before === 'Start')?.t,
    i = pat('nocturnalHypos').findIndex((e) => iso(e.startMs).slice(11, 16) === at && Math.floor((e.startMs - dayMs(0)) / DAY) === selDay(T));
  return i < 0 ? ['j:#none'] : p === '#start' ? [`j:#time|${PT}nocturnalHypos|${i}|startMs|5`] : of(PT + 'nocturnalHypos', i, p.replace('!', ''), p[0] === '!');
};
const RISE = /(#glMealsdiv>\.how>|\.how>\.gl-block>|#glMealsdiv>\.card>)\.gl-side>\.gl-table>tbody>tr>td$/,
  LOWS = /#glMealsdiv>\.gl-g2>\.card>\.gl-table>tbody>tr>td$/,
  isMeal = (x) => pat('postprandial').some((q) => q.label === x.row);
const CTX = /(ctx-why|#sidebarDataInfo.*|#aOKmsg.*|readiness-date-badge)$/;

export const rules = [
  // ── the mean of each hour, by day ──
  { at: /\.da-table>tbody>.*\.da-total>b$/, t: /^(.+)$/, to: (x) => dayOf(dayNo(x.row), 'mean', 1) },
  { at: /\.da-table>tbody>.*\.da-total>small$/, t: R('^#N\\s*(?:h|min)$'), to: (x) => ['j:#dayTime|' + resOf(dayNo(x.row)) + '|' + (/h$/.test(x.t) ? 60 : 1)] },
  { at: /\.da-table>tbody>.*\.da-(part>span|part>span>small|q\d|no|word)$/, t: R('^#N(?:\\s*min)?$'), none: 'mean of the readings in one hour of the clock, or its minutes of readings' },
  { at: /\.da-table>tbody>.*(tr|\.da-now)>th$/, skip: 'name of a row' },
  { at: /\.da-table>thead>/, skip: 'scale of a chart' },
  { at: /#glHoursdiv>/, skip: 'limit, unit or method' },
  // ── the head of the page ──
  {
    at: /#glWhen/,
    t: /^(\w{3} \d+ \w{3}) – (\w{3} \d+ \w{3}) (\d{4})$/,
    to: (x, m, T, g) => [g === 1 ? 'j:#dn|0' : g === 2 ? 'j:#dn|' + (CUR.exp.j.get('#nd') - 1) : 'j:#dy|' + (CUR.exp.j.get('#nd') - 1)]
  },
  { at: /#glWhen/, t: /^(\w{3} \d+ \w{3}) (\d{4})$/, to: (x, m, T, g) => [g === 1 ? 'j:#dn|0' : 'j:#dy|0'] },
  { at: /#glCover/, t: /^(.*) recorded, (.*) with no reading$/, to: ['j:#dur|recording.activeMin', 'j:#dur|' + Q + 'gapMin'] },
  { at: /#sidebarDataInfo/, t: R('^#N%$'), to: b(ROW.GMI) },
  // ── the charts with bars ──
  { at: SVG, when: (x, T) => token(x, T) === 'axis', skip: 'axis of a chart' },
  { at: SVG, when: (x, T) => token(x, T) === 'key', skip: 'the day or the name below a bar, at its right place' },
  { at: SVG, when: (x, T) => Array.isArray(token(x, T)), t: R('^#N$'), to: (x, m, T) => token(x, T) },
  {
    at: SVG,
    box: /^(A usual day|This day on a usual day|Every day on one clock|Fast rises by time of day|After each meal you entered|QTc through the night|Net carbs and|Glucose, three hours|Readings at each level \|)/,
    skip: 'axis of a chart'
  },
  { at: SVG, box: /^Readings at each level, this day/, none: 'count of the readings of one day at one level', t: R('^#N$') },
  { at: /#gl(Strip|Food|Quality|Near)\S*svg>text$/, t: /^(\w{3} \d+ \w{3})$/, to: (x) => ['j:#dn|' + dayNo(x.t)] },
  { at: /#gl(Strip|Food|Quality|Near)\S*svg>text$/, box: /^(The whole record|Events by day|When the sensor|Glucose, three)/, skip: 'axis of a chart' },
  { at: /#glFood\S*dx-fit>text$/, skip: 'axis of a chart' },
  // ── All Days, the rows ──
  { at: /(gl-date|gl-table>tbody>tr>td>a)$/, t: /^(\w{3} \d+ \w{3})$/, to: (x) => ['j:#dn|' + dayNo(x.t)] },
  { at: /#glRows\S*gl-table|gl-table>tbody>tr>td$/, not: /#glMeals|\.how/, col: 0, t: /^(\w{3} \d+ \w{3})$/, to: (x) => ['j:#dn|' + dayNo(x.t)] },
  {
    at: /gl-rows>\.tl-body>\.tl-row>\.tl-name>\.tl-v(>b)?$/,
    t: R('^#N$'),
    to: (x, m, T) => ['j:' + u('#at|' + (dayMs(dayNo(lastOf(x, T, /gl-date$/).t)) + secs(one(T, /gl-rows>\.tl-body>\.tl-cur>b$/).t) * 1000))]
  },
  { at: /(gl-rows>\.gl-at|\.tl-cur>b|#gltlTagb?)$/, skip: 'place of the blue line' },
  { at: /(\.tl-y>\.[tb]|#gltlRule\S*|\.tl-plot>span)$/, skip: 'axis of a chart' },
  { at: /#glRows\S*tl-foot>span$/, t: /^Empty: before the record starts \((\w{3} \d+ \w{3}), \d\d:\d\d\)/, to: ['j:#dn|0'] },
  { at: /#glRows\S*tl-foot>span$/, t: /after it ends \((\w{3} \d+ \w{3}), \d\d:\d\d\)/, to: () => ['j:#dn|' + (CUR.exp.j.get('#nd') - 1)] },
  { at: /#glRows\S*tl-foot>span$/, t: /starts \([^)]*, (\d\d:\d\d)\)/, to: () => ['j:#time|timeseries.cells|0|tMs|5'] },
  { at: /#glRows\S*tl-foot>span$/, t: /ends \([^)]*, (\d\d:\d\d)\)/, to: () => ['j:#endClock'] },
  { at: /#glRows\S*tl-foot>span$/, t: R('^Days (?:\\d+) to (?:\\d+) of #N$'), to: ['j:#nd'] },
  { at: /#glRows\S*(tl-foot>span|tl-b|tl-how)$/, skip: LIMIT },
  // ── the cards ──
  {
    at: /#glDayCards\S*ov-tv$/,
    box: /^(Time in range|Mean glucose|Variation|Time below|Time above|GMI|Day covered)/,
    t: R('^#N$'),
    to: (x, m, T) => {
      const p = DAYCARD[title(x)];
      return dayOf(selDay(T), p.replace('!', ''), p[0] === '!');
    }
  },
  {
    at: /#glDayCards\S*ov-tv$/,
    box: /^Morning rise/,
    t: R('^#N$'),
    to: (x, m, T) => {
      const i = (CUR.raw.patterns.dawnPhenomenon?.perDay || []).findIndex((q) => Math.floor((q.atMs - dayMs(0)) / DAY) === selDay(T));
      return i < 0 ? ['j:#none'] : of(PT + 'dawnPhenomenon.perDay', i, 'delta', 1);
    }
  },
  { at: /#glDayCards\S*ov-tv$/, box: /^Lows at night/, t: R('^#N$'), to: (x, m, T) => ['j:#inDay|' + PT + 'nocturnalHypos|' + selDay(T)] },
  { at: /#glDayCards\S*ov-tv$/, box: /^Fast rises/, t: R('^#N$'), to: (x, m, T) => ['j:#inDay|' + PT + 'excursions|' + selDay(T)] },
  { at: /#glDayCards\S*ov-tv$/, t: R('^#N$'), to: (x) => ['j:#no name for ' + title(x)], idle: 'a card of one day that has no rule stays unmatched' },
  { at: /#glDayCards\S*ov-ts$/, t: R('^all days #N$'), to: b(ROW['Mean glucose']) },
  { at: /#glDayCards\S*ov-ts$/, t: R('^CV, all days #N %'), to: b(ROW.CV) },
  {
    at: /#glDayCards\S*ov-ts$/,
    box: /^Time (below|above)/,
    t: R('^#N of #N readings'),
    to: (x, m, T, g) => (g === 2 ? dayOf(selDay(T), 'nMeasured') : [`j:#cnt|${selDay(T)}|${/below/.test(title(x)) ? 'low' : 'high'}`])
  },
  {
    at: /#glDayCards\S*ov-ts$/,
    box: /^Time (below|above)/,
    t: R(', and #N with no number'),
    to: (x, m, T) => dayOf(selDay(T), /below/.test(title(x)) ? 'nBelow' : 'nAbove'),
    idle: 'no made file has the word Low or High on the selected day'
  },
  { at: /#glDayCards\S*ov-ts$/, box: /^Day covered/, t: R('^#N of #N readings'), to: (x, m, T, g) => dayOf(selDay(T), g === 1 ? 'nMeasured' : 'coverageOf') },
  { at: /#glDayCards\S*ov-ts$/, skip: LIMIT },
  { at: /ov-tv$/, t: R('^#N$'), to: cardOf },
  { at: /ov-tv>small$/, skip: LIMIT },
  { at: /ov-ts$/, box: /^Mean glucose/, t: R('^middle value #N$'), to: j('!' + G + 'median') },
  { at: /ov-ts$/, box: /^GMI/, t: R('from the mean, #N days?'), to: j(G + 'gmiDays') },
  { at: /ov-ts$/, box: /^Time below/, t: R('goal: below #N %'), to: j(G + 'thresholds.tbrGoalInForcePct') },
  { at: /ov-ts$/, box: /^Sensor active/, t: /^(\d+) gaps?, (.*)$/, to: ['j:' + Q + 'gaps', 'j:#dur|' + Q + 'gapMin'] },
  { at: /ov-ts$/, box: /^Gaps/, t: /^(.*) with no reading$/, to: ['j:#dur|' + Q + 'gapMin'] },
  { at: /ov-ts$/, box: /^Readings/, t: R('each #N min'), to: j('recording.cadenceMin') },
  { at: /ov-ts$/, box: /^Day to day/, t: R('MODD, #N pairs'), to: () => ['j:' + V + 'moddPairs', 'c:MODD|Notes#1'] },
  { at: /ov-ts$/, box: /^Path length/, t: R('GVP, #N steps of #N min'), to: (x, m, T, g) => (g === 2 ? ['j:recording.cadenceMin'] : []) },
  { at: /ov-ts$/, box: /^Daily risk/, t: R('ADRR, #N of #N days'), none: 'count of the days of the ADRR' },
  { at: /ov-ts$/, box: /^Morning rise/, t: R('value of #N days?'), to: j(PT + 'dawnPhenomenon.nDays') },
  { at: /ov-ts$/, box: /^Lows at night/, t: R('^in #N nights?'), to: j(PT + 'nocturnalNightsCovered') },
  { at: /ov-ts$/, box: /^Fast rises/, t: R('^#N of them'), to: j('#mealN') },
  { at: /ov-ts$/, box: /^Peak after/, t: R('^after #N min, #N days?'), to: mealAt('timeToPeakMin', 'peakOf') },
  { at: /ov-ts$/, box: /^2 h after/, t: R('back in 3 h: #N % of #N days?'), to: mealAt('returnedToBaselinePct', 'returnedOf') },
  { at: /ov-ts$/, box: /^(Carbs|Sugars|Fiber) and/, t: R('#N days$'), to: j('nutrition.matchedDays') },
  { at: /ov-ts$/, box: /^QTc/, t: R('limit #N'), to: j(M + 'qtcThresholds.borderline') },
  { at: /ov-t[sl]$/, skip: LIMIT },
  // ── the cards with lines of numbers ──
  {
    at: /gl-row>b$/,
    box: /^Time in the five ranges/,
    t: R('^#N %$'),
    to: (x) => both(T + { 'Very low': 'tbr2_under54', Low: 'tbr1_54to69', 'In range': 'tir_70to180', High: 'tar1_181to250', 'Very high': 'tar2_over250' }[x.before.split(',')[0]])
  },
  { at: /gl-row>b$/, box: /^GRADE/, t: R('^#N %$'), to: (x) => ['j:' + V + 'grade.' + { 'Low values': 'hypoPct', 'Values in range': 'euPct', 'High values': 'hyperPct' }[x.before]] },
  { at: /gl-row>b$/, before: 'Dates in the record', t: R('^#N$'), to: ['j:#nd'] },
  { at: /gl-row>b$/, before: 'Days with a result', t: R('^#N$'), to: ['j:#len|timeseries.perDay'] },
  { at: /gl-row>b$/, before: 'Days of readings', t: R('^#N$'), to: j(G + 'gmiDays') },
  { at: /gl-row>b$/, before: 'Total variation (CV)', t: R('^#N %$'), to: b(ROW.CV) },
  { at: /gl-row>b$/, before: 'Step', t: R('^#N min$'), to: j('recording.cadenceMin') },
  { at: /gl-row>b$/, before: 'Days with no result', t: R('^#N$'), to: ['j:#refusedDays'] },
  { at: /gl-row>b$/, before: 'Shared days', t: R('^#N$'), to: () => [CUR.raw.nutrition ? 'j:nutrition.matchedDays' : 'j:#none'] },
  { at: /gl-row>b$/, box: /^About these numbers/, skip: LIMIT },
  { at: /gl-row>b$/, box: /^Your meals/, t: /^(\d\d:\d\d)$/, to: (x) => ['j:#of|' + PT + 'mealMarkers|' + pat('mealMarkers').findIndex((q) => q.label === x.before) + '|timeOfDay'] },
  {
    at: /(gl-key|gl-row)>b$/,
    box: /^Events (by|for)/,
    t: R('^#N$'),
    to: (x) => {
      const l = x.before || x.box.split(' | ').slice(0, x.box.split(' | ').lastIndexOf(x.t)).at(-1);
      return ['j:' + (EV[l] ? '#imp|' + EV[l] : l === 'All' ? '#len|ganglior_events' : l === 'With the ECGDex file' ? '#imp|fusion' : '#no name for ' + l)];
    }
  },
  { at: /gl-row>b$/, box: /^Selected low/, t: /^(\d\d:\d\d|—)$/, to: (x, m, T) => lowOf(T, x.before === 'Start' ? '#start' : x.before === 'Length' ? 'durMin' : '!min') },
  { at: /gl-row>b$/, box: /^Selected low/, t: R('^#N m'), to: (x, m, T) => lowOf(T, x.before === 'Length' ? 'durMin' : '!min') },
  { at: /gl-row>b$/, box: /^Heart and glucose/, before: 'Night glucose risk', t: R('^#N$'), to: b(ROW['→ nocturnal_glucose_risk']) },
  { at: /gl-row>b$/, box: /^Heart and glucose/, before: 'ECG night', t: R('^#N of #N min$'), to: j(F + 'glucoseCoverage.measuredMin', F + 'glucoseCoverage.ecgSpanMin') },
  {
    at: /gl-row>b$/,
    box: /^Heart and glucose/,
    t: R('^#N (?:ms|µV)$'),
    to: (x) => ['j:' + ({ PR: M + 'prMs', QRS: M + 'qrsDurMs', ST: M + 'stLevelUv', TWA: M + 'tWaveAlternans.uv' }[x.before] ?? '#no name for ' + x.before)]
  },
  { at: /gl-row>span$/, box: /^Time in the five ranges/, skip: LIMIT },
  // ── the Measurement Summary ──
  { at: /gl-s7>p$/, t: R('^The sensor was active for #N %'), to: b(ROW['Sensor active']) },
  { at: /gl-s7>p$/, t: R('^of the time\\. The record holds #N days?'), to: j(G + 'gmiDays') },
  { at: /gl-s7>p$/, t: R('^of readings and #N gaps?'), to: j(Q + 'gaps') },
  { at: /gl-s7>p$/, t: R('^#N %$'), to: b(ROW['TIR 70–180']) },
  { at: /gl-s7>p$/, t: R('^of the readings are in the range [^,]*, #N %$'), to: j(CARD['Time below range']) },
  { at: /gl-s7>p$/, t: R('^are below and #N %$'), to: j(CARD['Time above range']) },
  { at: /gl-s7>p$/, t: R('^The mean is #N m'), to: b(ROW['Mean glucose']) },
  { at: /gl-s7>p$/, t: R('GMI is #N %$'), to: b(ROW.GMI) },
  { at: /gl-s7>p$/, t: R('ADAG formula gives #N %$'), to: b(ROW['Est. HbA1c']) },
  { at: /gl-s7>p$/, t: R('^CV is #N %$'), to: b(ROW.CV) },
  { at: /gl-s7>p$/, t: R('^The app found #N lows?'), to: b(ROW['Nocturnal hypos']) },
  { at: /gl-s7>p$/, t: R(' in #N nights? with data'), to: j(PT + 'nocturnalNightsCovered') },
  { at: /gl-s7>p$/, t: R('middle morning rise is #N m'), to: j(CARD['Morning rise']) },
  { at: /gl-s7>p$/, t: R('^on #N days?\\.'), to: j(PT + 'dawnPhenomenon.nDays') },
  { at: /gl-s7>p$/, t: R('lab A1c is #N %\\. GMI differs from it by #N %'), to: j(Z + 'profile.labA1cGroundTruth', '#gmiLab') },
  { at: /gl-s7>p$/, skip: LIMIT },
  // ── the lines below the charts ──
  { at: /tl-foot$/, box: /^A usual day/, t: R('half hour of #N dates'), to: ['j:#dates'] },
  { at: /tl-foot$/, box: /^Days \|/, t: R('^Days of readings: #N readings'), to: b(ROW.Readings) },
  { at: /tl-foot$/, box: /^Days \|/, t: R('end to end\\. #N days? ha'), to: j('timeseries.perDayRefused.count') },
  { at: /tl-foot$/, box: /^Events by day/, t: R('Days (?:\\d+) to (?:\\d+) of #N'), to: ['j:#nd'] },
  { at: /tl-foot$/, box: /^Heart and glucose, one/, t: /^ECG night \((\w{3} \d+ \w{3})\)/, to: ['j:#dateMs|' + F + 'ecgSpan.startEpochMs'] },
  { at: /tl-foot$/, box: /^Heart and glucose, one/, t: R('CGM window by #N min'), to: j(F + 'overlapMin') },
  { at: /tl-foot$/, box: /^Heart and glucose, one/, t: R('measured for #N of #N min'), to: j(F + 'glucoseCoverage.measuredMin', F + 'glucoseCoverage.ecgSpanMin') },
  { at: /tl-foot$/, box: /^QTc through/, t: R('^ms\\. #N parts .* r = #N'), to: j(M + 'qtcGlucoseTrend.nEpochs', M + 'qtcGlucoseTrend.pearsonR') },
  { at: /tl-foot$/, box: /^Net carbs and/, t: R('#N matched days'), to: j('nutrition.matchedDays') },
  { at: /(tl-foot|gl-none|gl-about>div>p|gl-about>div>\.gl-row>span)$/, skip: LIMIT },
  { at: /#glDayTl\S*(tl-foot>span|tl-b|tl-how)$/, skip: LIMIT },
  // ── One Day ──
  { at: /gl-pick>b$/, t: /^(\w{3} \d+ \w{3}) (\d{4})$/, to: (x, m, T, g) => [`j:#${g === 1 ? 'dn' : 'dy'}|${dayNo(x.t)}`] },
  { at: /#gltlv-g/, t: R('^#N$'), to: (x, m, T) => ['j:' + u('#at|' + (dayMs(selDay(T)) + lineSec(T) * 1000))] },
  {
    at: /#gltlv-u\S*(tl-v|>b)$/,
    t: R('^#N$'),
    to: (x, m, T) => {
      const i = CUR.raw.timeseries.agpHourly.findIndex((q) => q.h * 3600 <= lineSec(T) && lineSec(T) < (q.h + 0.5) * 3600);
      return CUR.raw.timeseries.agpHourly[i]?.n >= 10 ? of('timeseries.agpHourly', i, 'p50', 1) : ['j:#none'];
    }
  },
  { at: /#gltlv-|#gltlBody\S*tl-name>span$/, skip: LIMIT },
  ...['!mean', 'tir', 'tbr', 'tar', 'cv', 'gmi'].map((p, i) => ({
    at: /#glDayTables\S*gl-table>tbody>tr>td$/,
    col: i + 1,
    t: R('^#N(?: %| m\\S+)?$'),
    to: (x) => dayOf(dayNo(x.row), p.replace('!', ''), p[0] === '!')
  })),
  // ── the days with no result: the same block stands on two pages ──
  { at: /#(glDayTables|dailyBody)\S*tbl-wrap>table>tbody>tr>td$/, col: 0, when: (x) => resOf(dayNo(x.t)) < 0, t: /^(\w{3} \d+ \w{3})(?:, \d{4})?$/, to: (x) => ['j:#dn|' + dayNo(x.t)] },
  {
    at: /#(glDayTables|dailyBody)\S*mono$/,
    col: 1,
    when: (x) => /under-6|clock-seam/.test(x.box),
    t: R('^#N$'),
    to: (x) =>
      of(
        'timeseries.perDayRefused.days',
        CUR.raw.timeseries.perDayRefused.days.findIndex((d) => ymd(d.day) === dayMs(dayNo(x.row.replace(/, \d{4}$/, '')))),
        'n'
      )
  },
  {
    at: /#glDayTables\S*q-note>b$/,
    t: R('^#N$'),
    to: (x) => [/of$|dates?$/.test(x.before) ? 'j:#daysAll' : /holds$|a row:$/.test(x.before) ? 'j:#len|timeseries.perDay' : 'j:timeseries.perDayRefused.count']
  },
  { at: /#glDayTables\S*q-note$/, t: R('over the #N kept'), to: ['j:#len|timeseries.perDay'] },
  { at: /tbody>tr>td>code$/, box: /under-6/, skip: LIMIT },
  { at: /#glDayTables\S*(q-note|td|code)$/, skip: LIMIT },
  // ── Night & Meals ──
  { at: LOWS, col: 0, t: /^(\w{3} \d+ \w{3})$/, to: (x) => ['j:#dn|' + dayNo(x.t)] },
  { at: LOWS, col: 1, t: /^(\d\d:\d\d)$/, to: (x, m, T) => [`j:#time|${PT}nocturnalHypos|${evRow('nocturnalHypos', x, T)}|startMs|5`] },
  { at: LOWS, col: 2, t: R('^#N min$'), to: evOf('nocturnalHypos', 'durMin') },
  { at: LOWS, col: 3, t: R('^#N m'), to: evOf('nocturnalHypos', '!min') },
  { at: RISE, when: isMeal, col: 1, t: /^(\d\d:\d\d)$/, to: (x) => ['j:#of|' + PT + 'mealMarkers|' + pat('mealMarkers').findIndex((q) => q.label === x.row) + '|timeOfDay'] },
  ...['!peakDeltaMgdl', 'timeToPeakMin', '!delta2hMgdl', 'returnedToBaselinePct', 'nDays'].map((p, i) => ({ at: RISE, when: isMeal, col: i + 2, t: R('^#N(?: %| m\\S+)?$'), to: mealAt(p) })),
  { at: RISE, col: 0, t: /^(\w{3} \d+ \w{3})$/, to: (x) => ['j:#dn|' + dayNo(x.t)] },
  { at: RISE, col: 1, t: /^(\d\d:\d\d)$/, to: (x, m, T) => [`j:#time|${PT}excursions|${evRow('excursions', x, T)}|startMs|5`] },
  { at: RISE, col: 2, t: R('^#N m'), to: evOf('excursions', '!rise') },
  { at: RISE, col: 3, t: R('^#N m'), to: evOf('excursions', '!rateMgMin') },
  { at: RISE, col: 4, t: R('^#N(?: m|$)'), to: evOf('excursions', '!peak') },
  { at: RISE, col: 5, t: /^(—)$/, to: (x, m, T) => [CUR.raw.patterns.excursions[evRow('excursions', x, T)]?.annotated ? 'j:#no dash for a rise near a meal' : 'j:#none'] },
  { at: /#glMeals\S*how>summary$/, t: R('^Each fast rise \\(#N\\)$'), to: b(ROW.Excursions) },
  { at: /#glMeals\S*(th|card-h)$/, skip: LIMIT },
  // ── Food & Heart, the table ──
  ...['netCarbs', 'sugars', 'fiber', '!glucoseMean', 'tir', 'cv'].map((p, i) => ({
    at: /#glFood\S*gl-table>tbody>tr>td$/,
    col: i + 1,
    t: R('^#N(?: g| %| m\\S+)?$'),
    to: (x) => of('nutrition.perDay', nutRow(x), p.replace('!', ''), p[0] === '!')
  })),
  { at: /(#glKey(In|Low|High)|#gl\S+gl-legend)/, skip: LIMIT },
  // ── the notes of the table that only the page has ──
  { at: /#tblBody/, col: 5, t: /app limit: (.*)$/, skip: LIMIT },
  { at: /#tblBody/, row: /^— (Core|Person)/, col: 5, t: /(.*)/, skip: 'method, or a line from the profile' },
  { at: /#tblBody/, row: /^Spread of/, col: 5, t: /(.*)/, skip: 'method' },
  { at: /#tblBody/, row: /^— Postprandial/, col: 5, t: R('· #N meals?'), to: ['j:#len|' + PT + 'postprandial'] },
  // ── the words after an export ──
  { at: /#said>\.clean/, t: R('\\(#N rows'), to: () => ['k:rows', 'j:#len|timeseries.cells'] },
  { at: /#aOKmsg/, t: R('exported \\(#N rows'), to: () => ['k:rows', 'j:#len|timeseries.cells'] },
  { at: /#said>/, skip: 'words of the page' },
  // ── the header and the hero ──
  { at: /(#srbScore\.srb-score|\.readiness-score)$/, t: R('^#N$'), to: b(ROW['Stability score']) },
  { at: CTX, t: R('(?:^|Analyzed |· )#N readings'), to: b('recording.readings') },
  { at: CTX, t: R('#N-min cadence'), to: j('recording.cadenceMin') },
  { at: CTX, t: R('GMI #N%?'), to: b(ROW.GMI) },
  { at: CTX, t: R('#N% sensor active'), to: b(ROW['Sensor active']) },
  { at: CTX, t: R('#N days active'), to: b(ROW['Active duration']) },
  { at: CTX, t: R('· #Nh(?= ·|$)'), to: ['j:recording.activeMin*0.0166666667~0'] },
  { at: /(readiness-date-badge|ctx-mode)$/, t: R('#N-day'), to: () => ['c:Tier|Value#0', 'j:#str|recording.tierNote|^(\\d+) days'] },
  { at: /ctx-conf$/, t: R('^#N days ·'), to: () => ['c:Tier|Notes#0', 'j:#str|recording.tierNote|^(\\d+) days'] },
  { at: /rs-val$/, t: R('^#N%?$'), to: named },
  { at: /readiness-note>b$/, before: 'Time-in-range', t: R('^#N%?$'), to: b(ROW['TIR 70–180']) },
  { at: /readiness-note>b$/, before: 'CV', t: R('^#N%?$'), to: b(ROW.CV) },
  { at: /readiness-note>b$/, t: R('^#N%?$'), to: j(NAME['Below Range']) },
  { at: /readiness-note$/, t: R('<#N% (?:hypo )?goal'), to: j(G + 'thresholds.tbrGoalInForcePct') },
  { at: /readiness-note$/, t: R('#N min of nocturnal compression-low'), to: b(ROW['Compression flagged']) },
  { at: /readiness-note$/, skip: LIMIT },
  { at: /readiness-zone-chip$/, t: R('Dawn phenomenon · #N'), to: j(NAME['Dawn rise']) },
  { at: /readiness-zone-chip$/, t: R('#N nocturnal hypos?'), to: b(ROW['Nocturnal hypos']) },
  { at: /readiness-zone-chip$/, t: R('^#N% sensor active'), to: b(ROW['Sensor active']) },
  { at: /readiness-zone-chip$/, t: R('· ×#N'), to: b(ROW['Data confidence']) },
  { at: /readiness-zone-chip$/, t: R('GMI vs lab A1c #N%'), to: j('#gmiLab') },
  { at: /readiness-zone-chip$/, t: R('calibrated #N'), to: j(NAME.Calibrated) },
  { at: /ctx-note>b$/, t: R('^#N m[gm]'), to: j(NAME.Calibrated) },
  { at: /ctx-note$/, t: R('matches the #N m'), to: j('!' + Z + 'sensorBiasCalibration.labImpliedEAG') },
  { at: /ctx-note$/, t: R('your #N% lab A1c'), to: j(Z + 'profile.labA1cGroundTruth') },
  { at: /(#calibRow|#calibState)/, t: R('applied #N'), to: j(NAME.Calibrated) },
  { at: /ctx-(note|conf|note>b)$/, skip: LIMIT },
  // ── the loaded files and the meals ──
  { at: /#gluChipName/, skip: 'name of a file' },
  { at: /#ecgJsonStatus/, skip: 'date and version of the loaded ECGDex file' },
  { at: /#nutStatus/, t: R('^✅ #N-day daily summary'), none: 'count of the food log' },
  { at: /#nutStatus/, t: R('^✅ .*servings → #N meal markers'), none: 'count of the food log' },
  { at: /mr-time$/, t: /^(\d\d:\d\d)$/, to: (x, m, T) => ['j:#of|' + PT + 'mealMarkers|' + nth(x, T, /mr-time$/) + '|timeOfDay'] },
  // ── the scope ──
  { at: /scope-readout>span>b$/, t: /^(\w{3} \d+ \w{3} \d\d:\d\d) – (\w{3} \d+ \w{3} \d\d:\d\d)$/, to: ['j:#edge|start|24', 'j:#edge|end|24'] },
  { at: /scope-readout>span$/, t: R('^span #N'), none: 'length of the window on the screen' },
  { at: /scope-readout>span$/, t: R('^#N d total$'), to: ['j:#span|1440'] },
  { at: /scope-legend>span$/, skip: LIMIT },
  { at: /select>option$/, skip: SET },
  // ── the profile ──
  { at: /#dxp(Bmi|Bsa|Rmr)|prof-derived-item/, t: R('^#N(?: |$)'), none: 'computed from the profile' },
  { at: /(dxp-|prof-|#profile|#calibRow)/, skip: NORM },
  // ── the signal quality ──
  { id: 'fact', at: /#sensorCard.*q-val$/, box: /\| (Coverage|Epoch population|Flatline share|Rail census) \| glucose:cgm/, t: R('^#N$'), none: FACT },
  { at: /#sensorCard/, t: R('· #N channel · #N of the #N facts'), none: 'count of the channels and facts of the card' },
  { at: /sq-col-why$/, t: R('^#N of the #N facts'), none: 'count of the channels and facts of the card' },
  { at: /#sensorCard.*mini-sub$/, t: R('^#N listed · #N read'), none: 'count of side files' },
  { at: /#sensorCard/, skip: LIMIT },
  // ── the tiles ──
  { at: /#qualityCard.*q-val$/, box: /Active time/, t: R('^#Nd$'), to: b(ROW['Active duration']) },
  { at: /#qualityCard.*q-val$/, box: /Active time/, t: R('^#Nh$'), to: ['j:recording.activeMin*0.0166666667~0'] },
  { at: /q-val$/, box: /Largest drift/, t: R('^#N$'), to: j('!#drift') },
  { id: 'tile', at: /(kpi-val|q-val)$/, not: /#ppgr|#nutBody/, t: R('^#N(?:%|m)?$'), to: named },
  { at: /kpi-sub$/, box: /^GMI/, t: R('· #N d of wear'), to: j(G + 'gmiDays') },
  { at: /kpi-sub$/, box: /^GMI vs/, t: R('GMI #N vs lab #N'), to: j(G + 'gmi', Z + 'profile.labA1cGroundTruth') },
  { at: /kpi-sub$/, box: /^GVP/, t: R('· #N/#N steps of #N min'), to: (x, m, T, g) => (g === 3 ? ['j:recording.cadenceMin'] : g === 2 ? ['j:#cellsN'] : []) },
  { at: /(kpi|q)-sub$/, box: /MODD/, t: R('· #N pairs'), to: () => ['j:' + V + 'moddPairs', 'c:MODD|Notes#1'] },
  { at: /(kpi|q)-sub$/, t: R('#N gaps?'), to: j(Q + 'gaps') },
  { at: /kpi-sub$/, t: R('gaps? · #N min'), to: j(Q + 'gapMin') },
  { at: /kpi-sub$/, box: /^Time Below/, t: R('goal <#N'), to: j(G + 'thresholds.tbrGoalInForcePct') },
  { at: /#qualityCard.*q-sub$/, t: R('^of #Nd span'), to: ['j:#span|1440'] },
  {
    at: /#variBody.*q-sub$/,
    box: / CV \|/,
    t: R('· mean #N · n #N'),
    to: (x, m, T, g) => (g === 1 ? ['j:' + u('#part|' + PARTS.indexOf(part(x)))] : ['j:' + D + 'n.' + part(x), 'c:CV · ' + part(x) + '|Notes#2'])
  },
  { at: /#variBody.*q-sub$/, box: / CV \|/, t: R('· n #N$'), to: (x) => ['j:' + D + 'n.' + part(x), 'c:CV · ' + part(x) + '|Notes#2'] },
  { at: /#variBody.*mini-sub$/, t: R('total CV #N%?'), to: j(D + 'totalCV') },
  { at: /(kpi-sub|kpi-label|q-sub|q-lbl)$/, not: /#ppgr/, skip: LIMIT },
  { at: /#qualityCard.*q-note/, t: R('— #N cell\\(s\\) read Low and #N read High'), to: j(Q + 'outOfRange.below', Q + 'outOfRange.above') },
  { at: /#qualityCard.*q-note/, skip: LIMIT },
  // ── the sensor sessions ──
  { at: /#sessionBody.*card-h>span$/, t: R('^#N wears? detected'), to: j(Q + 'sessionCount') },
  { at: /#sessionBody.*card-h>span$/, skip: 'version' },
  { at: /#sessionBody.*td$/, col: 0, t: /^#(\d+)$/, to: ses('idx') },
  {
    at: /#sessionBody.*mono$/,
    col: 1,
    t: /^(\w{3} \d+ \w{3})–(\w{3} \d+ \w{3})$/,
    to: (x, m, T, g) => (g === 1 ? ['j:#date|' + Q + 'sensorSessions|' + sessRow(x) + '|startEpochMs'] : ['j:#sessEnd|' + sessRow(x)])
  },
  { at: /#sessionBody.*mono$/, col: 2, t: R('^#Nd$'), to: ses('days') },
  { at: /#sessionBody.*mono$/, col: 3, t: R('^#N$'), to: ses('median', 1) },
  { at: /#sessionBody.*mono$/, col: 4, t: R('^#N$'), to: ses('driftMgdlPerDay', 1) },
  { at: /sess-tog>span$/, t: R('the global median \\(#N m'), to: () => ['j:' + u(CUR.raw.quality.sessionCorrections.globalMedian != null ? Q + 'sessionCorrections.globalMedian' : G + 'median')] },
  { at: /#sessionBody/, t: R('^One wear drifts #N m'), to: j('!#drift') },
  // ── the ranges ──
  {
    at: /tir-seg>span$/,
    t: R('^#N%$'),
    to: (x, m, T) => {
      const v = BAR.filter((k) => CUR.raw.glycemic.timeInRanges[k] >= 7)[nth(x, T, /tir-seg>span$/)];
      return [v ? ref(T0 + v) : 'j:#no name for this bar'];
    }
  },
  { at: /tir-leg>b$/, t: R('^#N%?$'), to: (x) => both(T + TIR[x.box.split(' | ')[0]]) },
  { at: /tir-leg-s$/, skip: LIMIT },
  { at: /#tirBody.*q-note>b$/, before: 'over', t: R('^#N$'), to: j(G + 'nTir') },
  { at: /#tirBody.*q-note>b$/, t: R('^#N%?$'), to: b(ROW['TITR 70–140']) },
  { at: /#tirBody.*q-note$/, t: R('70–180 \\(#N%? there'), to: b(ROW['TIR 70–180']) },
  { at: /(#tirBody|#agpSection.*card-h)/, skip: LIMIT },
  // ── the daily profile ──
  { at: /#agpBody.*mini-sub$/, t: R('· #N days stacked .* #N of #N half-hour'), to: (x, m, T, g) => [both(ROW['Active duration']), ['j:#agpFull'], ['j:#agpN']][g - 1] },
  { at: /#agpBody.*q-note$/, t: R('with #N days they'), to: b(ROW['Active duration']) },
  {
    at: /#agpBody.*title$/,
    t: R('^(\\d\\d:\\d\\d) · median #N m[^·]*· n=#N'),
    to: (x, m, T, g) => {
      const i = +m[1].slice(0, 2) * 2 + (m[1][3] === '3' ? 1 : 0);
      return g === 1 ? ['j:#hhmmH|' + i] : of('timeseries.agpHourly', i, g === 2 ? 'p50' : 'n', g === 2);
    }
  },
  {
    at: /#agpBody.*title$/,
    t: R('^(\\d\\d:\\d\\d) · .*n=#N'),
    to: (x, m, T, g) => {
      const i = +m[1].slice(0, 2) * 2 + (m[1][3] === '3' ? 1 : 0);
      return g === 1 ? ['j:#hhmmH|' + i] : of('timeseries.agpHourly', i, 'n');
    }
  },
  { at: /#agpBody/, skip: 'axis, unit or method' },
  // ── variability ──
  { at: /#variBody.*q-note>b$/, before: '—', t: R('^#N%$'), to: j(V + 'grade.hypoPct') },
  { at: /#variBody.*q-note>b$/, before: 'from hypo ·', t: R('^#N%$'), to: j(V + 'grade.euPct') },
  { at: /#variBody.*q-note>b$/, t: R('^#N%$'), to: j(V + 'grade.hyperPct') },
  { at: /#variBody/, skip: LIMIT },
  // ── the patterns ──
  { at: /#patternsBody.*gang-pill$/, t: R('(?:present · |not flagged \\()#N m'), to: j(NAME['Dawn rise']) },
  { at: /#patternsBody.*gang-pill$/, box: /^Dawn/, t: /^(—)$/, to: j(NAME['Dawn rise']) },
  { at: /#patternsBody.*gang-pill$/, t: R('over #N covered nights?'), to: j(PT + 'nocturnalNightsCovered') },
  { at: /#patternsBody.*gang-pill$/, t: R('\\(#N nights? read'), to: j(PT + 'nocturnalNightsCovered') },
  { at: /#patternsBody.*gang-pill>b$/, t: R('^#N meal-annotated'), to: j('#mealN') },
  { at: /#patternsBody.*gang-pill>b$/, box: /hypos/, t: R('^#N$'), to: b(ROW['Nocturnal hypos']) },
  { at: /#patternsBody.*gang-pill>b$/, box: /excursion/, t: R('^#N$'), to: b(ROW.Excursions) },
  { at: /#patternsBody.*mini-sub$/, t: R('· median #N m'), to: j(NAME['Dawn rise']) },
  { at: /#patternsBody.*mini-sub$/, t: R('flagged ≥#N$'), to: j('!' + PT + 'dawnPhenomenon.flagThresholdMgdl') },
  { at: /#patternsBody.*(svg|dx-fit)/, skip: 'axis of a chart' },
  {
    at: ST,
    t: /^(\d\d:\d\d)$/,
    to: (x, m, T) => (isEx(x) ? ['j:#time|' + PT + 'excursions|' + nth(x, T, ST, isEx) + '|startMs|5'] : ['j:#time|' + PT + 'nocturnalHypos|' + nth(x, T, ST, (y) => !isEx(y)) + '|startMs|5'])
  },
  { at: /#patternsBody.*ge-meta$/, t: R('^#N m[^ ]+ · #N m[^·]*· peak #N'), to: ex('!rise', '!rateMgMin', '!peak') },
  { at: /#patternsBody.*ge-meta$/, t: R('^min #N · #Nm'), to: hy('!min', 'durMin') },
  { at: /#patternsBody.*(q-note|ge-conf|mini-sub)/, skip: LIMIT },
  // ── the meals ──
  { at: /#ppgrBody.*q-val$/, t: R('^#N$'), to: pp('!peakDeltaMgdl') },
  { at: /#ppgrBody.*div>span$/, t: R('^#N meals? in the log'), to: pp('nDays') },
  { at: /#ppgrBody.*q-sub>b$/, before: 'peak at', t: R('^#N(?: min)?$'), to: pp('timeToPeakMin') },
  { at: /#ppgrBody.*q-sub>b$/, before: 'Δ', t: R('^#N$'), to: pp('!delta2hMgdl') },
  { at: /#ppgrBody.*q-sub>b$/, t: R('^#N%?$'), to: pp('returnedToBaselinePct') },
  { at: /#ppgrBody.*q-sub$/, t: R('^of #N (?:meals? )?within'), to: pp('returnedOf') },
  { at: /#ppgrBody.*q-sub$/, t: R('peak on #N of #N meals'), to: pp('peakOf', 'nDays') },
  { at: /#ppgr/, skip: LIMIT },
  { at: /#mealCard|#mealSeed/, skip: LIMIT },
  // ── the food log ──
  { at: /#nutBody.*q-val$/, t: R('^#N$'), to: (x) => ['j:' + (NUT[x.box.split(' | ')[1].replaceAll('\u00a0', ' ')] || '#no name for ' + x.box.slice(0, 30))] },
  { at: /#nutBody.*q-sub$/, t: R('· #N days'), to: j('nutrition.matchedDays') },
  { at: /#nutBody.*q-sub$/, t: R('relation at #N days'), to: j('nutrition.matchedDays') },
  { at: /#nutBody.*mini-sub$/, t: R('^#N shared days · r = #N'), to: j('nutrition.matchedDays', 'nutrition.correlations.carbsVsMean') },
  { at: /#nutBody.*(svg|dx-fit)/, skip: 'axis of a chart' },
  { at: /#nutBody.*td$/, not: /mono/, col: 0, t: /^(\w{3} \d+ \w{3})$/, to: (x) => ['j:#date|nutrition.perDay|' + nutRow(x) + '|date'] },
  ...['netCarbs', 'sugars', 'fiber', '!glucoseMean', 'tir', 'cv'].map((p, i) => ({
    at: /#nutBody.*mono$/,
    col: i + 1,
    t: R('^#N[g%]?$'),
    to: (x) => of('nutrition.perDay', nutRow(x), p.replace('!', ''), p[0] === '!')
  })),
  { at: /#nutBody/, skip: LIMIT },
  // ── the days ──
  { at: /#dailyBody.*mini-sub$/, t: R('^#N of #N days drawn'), to: ['j:#len|timeseries.perDay', 'j:#daysAll'] },
  { at: /#dailyBody.*mini-sub$/, t: R('^#N days ·'), to: ['j:#daysAll'] },
  { at: /#dailyBody.*td$/, not: /mono|code/, col: 0, t: /^(\w{3} \d+ \w{3})$/, to: (x) => ['j:#date|timeseries.perDay|' + dayRow(x) + '|day'] },
  ...['!mean', 'tir', 'tbr', 'tar', 'cv', 'gmi'].map((p, i) => ({ at: /#dailyBody.*mono$/, col: i + 1, t: R('^#N%?$'), to: day(p.replace('!', ''), p[0] === '!') })),
  { at: /#dailyBody.*q-note>b$/, before: 'of', t: R('^#N$'), to: ['j:#daysAll'] },
  { at: /#dailyBody.*q-note>b$/, before: 'a row:', t: R('^#N$'), to: ['j:#len|timeseries.perDay'] },
  { at: /#dailyBody.*q-note>b$/, before: 'holds', t: R('^#N$'), to: ['j:#len|timeseries.perDay'] },
  { at: /#dailyBody.*q-note>b$/, t: R('^#N$'), to: j('timeseries.perDayRefused.count') },
  { at: /#dailyBody.*q-note$/, t: R('over the #N kept'), to: ['j:#len|timeseries.perDay'] },
  { at: /#dailyBody.*q-note$/, t: R('· #N refused'), to: j('timeseries.perDayRefused.count') },
  { at: /#dailyBody/, skip: 'axis or method' },
  // ── the card with the ECG night ──
  { at: /#fusionBody.*(q-note|\.fx-.*)$/, t: R('ECG recording \\(#N min\\)'), to: j(F + 'overlapMin') },
  { at: /fx-inputs$/, t: R('^CV #N%? · MAGE #N · dawn #N(?: · autonomic #N)?'), to: (x, m, T, g) => both([ROW.CV, ROW.MAGE, NAME['Dawn rise'], ROW['Autonomic risk']][g - 1]) },
  { at: /#fusionBody.*gang-pill$/, t: R('^#N/h'), to: b(ROW['bσ(lnRMSSD) slope']) },
  { at: /#fusionBody.*gang-pill$/, t: R('recomputed from #N windows'), to: j(F + 'ecgInputs.nWindowsRegressed') },
  { at: /#fusionBody.*gang-pill>b$/, before: 'surge escalation', t: R('^#N%?$'), to: j(F + 'ecgInputs.surgeEscalationPct') },
  { at: /#fusionBody.*gang-pill>b$/, t: R('autonomic risk #N'), to: b(ROW['Autonomic risk']) },
  { at: /#fusionBody.*gang-pill>b$/, t: R('^QTc #N ms'), to: b(ROW['QTc (ECGDex)']) },
  { at: /#fusionBody.*gang-pill>b$/, before: 'PR', t: R('^#N ms'), to: j(M + 'prMs') },
  { at: /#fusionBody.*gang-pill>b$/, before: 'QRS', t: R('^#N ms'), to: j(M + 'qrsDurMs') },
  { at: /#fusionBody.*gang-pill>b$/, before: 'ST', t: R('^#N µV'), to: j(M + 'stLevelUv') },
  { at: /#fusionBody.*gang-pill>b$/, t: R('^TWA #N µV'), to: j(M + 'tWaveAlternans.uv') },
  { at: /#fusionBody.*gang-pill$/, t: R('· #N of #N min covered'), to: j(F + 'glucoseCoverage.nightMeasuredMin', F + 'glucoseCoverage.nightSpanMin') },
  { at: /#fusionBody.*q-note$/, t: R('^QTc #N ms is .*threshold #N ms'), to: j(M + 'qtcMs', M + 'qtcThresholds.borderline') },
  { at: /#fusionBody.*q-note$/, t: R('ECG night \\(#N of #N min between'), to: j(F + 'glucoseCoverage.nightMeasuredMin', F + 'glucoseCoverage.nightSpanMin') },
  { at: /#fusionBody.*mini-sub$/, t: R('^#N epochs aligned · r = #N'), to: j(M + 'qtcGlucoseTrend.nEpochs', M + 'qtcGlucoseTrend.pearsonR') },
  { at: /#fusionBody.*q-note$/, t: R('^QTc ranged (\\d+)–(\\d+) ms'), to: j(M + 'qtcGlucoseTrend.qtcRangeMs.0', M + 'qtcGlucoseTrend.qtcRangeMs.1') },
  { at: /#fusionBody.*q-note>b$/, t: R('^r = #N'), to: j(M + 'qtcGlucoseTrend.pearsonR') },
  { at: /#fusionBody.*(svg|dx-fit)/, skip: 'axis of a chart' },
  { at: /#fusionBody.*gang-pill$/, t: R('^#N$'), to: b(ROW['→ nocturnal_glucose_risk']) },
  { at: /#fusionBody.*(ge-meta|q-note)$/, t: R('#N of #N min (?:measured|of the ECG)'), to: j(F + 'glucoseCoverage.measuredMin', F + 'glucoseCoverage.ecgSpanMin') },
  { at: /#fusionBody.*q-note$/, t: R('CGM window by #N min'), to: j(F + 'overlapMin') },
  { at: /#fusionBody/, skip: 'limit, date, source or method' },
  // ── the events ──
  { at: /#gangCount/, t: R('^#N$'), to: ['j:#len|ganglior_events'] },
  { at: /#gangBody.*gang-pill>b$/, t: R('^#N$'), to: (x) => ['j:#imp|' + String(x.box).split(' | ')[1]] },
  { at: GT, t: /^(\d\d:\d\d:\d\d)$/, to: gv('t') },
  { at: /#gangBody.*ge-conf$/, t: R('^conf #N'), to: gv('conf') },
  { at: /#gangBody.*ge-meta$/, t: R('riseMgdl #N'), to: gv('meta.riseMgdl') },
  { at: /#gangBody.*ge-meta$/, t: R('rateMgMin #N'), to: gv('meta.rateMgMin') },
  { at: /#gangBody.*ge-meta$/, t: R('nadir #N'), to: gv('meta.nadir') },
  { at: /#gangBody.*ge-meta$/, t: R('minMgdl #N'), to: gv('meta.minMgdl') },
  { at: /#gangBody.*ge-meta$/, t: R('durMin #N'), to: gv('meta.durMin') },
  { at: /#gangBody.*ge-meta$/, t: R('autoRisk #N'), to: gv('meta.autoRisk') },
  { at: /#gangBody.*ge-meta$/, t: R('value #N'), to: gv('meta.value') },
  { at: /#gangBody.*ge-meta$/, t: R('glyVar #N'), to: gv('meta.glyVar') },
  { at: /#gangBody.*ge-meta$/, t: R('nightCV #N'), to: gv('meta.nightCV') },
  { at: /gang-more$/, t: R('^\\+ #N more'), to: ['j:#evMore|160'] },
  { at: /#gangBody.*q-note/, skip: 'example of the shape of an event' },
  // ── the full table ──
  { id: 'table', at: /#tblBody/, when: (x) => COLS[x.col] && x.col < 5, t: /(^[—–]$|[-−+]?\d[\d,]*(?:\.\d+)?)/g, to: cell },
  { id: 'table', at: /#tblBody/, col: 5, when: (x) => /\d/.test(x.t), t: /([-−+]?\d[\d,]*(?:\.\d+)?)/g, to: cell },
  { at: /#tblBody/, col: 0, skip: 'name of a row' },
  { at: /#tblBody/, col: 4, skip: 'name of a row' },
  // ── the page around the results ──
  { at: /(version-badge|logo-sub|\.dxl|privacy-card)/, skip: 'version, license or source' }
];
export const pairs = (exp) => {
  const out = [],
    raw = CUR.raw;
  if (exp.c)
    for (const [r, p] of Object.entries(ROW))
      if (exp.c.by.has(r) && exp.c.get(r + '|Value') === 'no night covered' && raw.patterns.nocturnalNightsCovered === 0 && raw.patterns.nocturnalHypos === null)
        exp.j.also.add('j:' + PT + 'nocturnalNightsCovered'); /* the CSV says the absence in words */
      else if (exp.c.by.has(r)) out.push(['c:' + r + '|Value', p[0] === '!' ? 'j:' + p.slice(1) : 'j:' + p, p[0] === '!' && CUR.mmol ? 0.0555082417 : 1, null, 0]);
  exp.j.also.add('j:timeseries.cells.*.v'); // the pairs of the cleaned CSV read each cell
  const has = (p) => dig(raw, p) !== undefined,
    two = (a, b) => {
      if (has(a) && has(b)) out.push(['j:' + a, 'j:' + b]);
    }; // one fact at two places of the JSON
  two(G + 'n', G + 'nMeasured');
  for (const k of ['hypo', 'hypo2', 'hyper', 'hyper2']) two(V + k + 'Episodes', V + 'episodeDetail.' + k + 'Episodes.n');
  two(Q + 'dataQualityConfidence', Z + 'dataQualityConfidence');
  two(F + 'ecgInputs.sigma_lnRMSSD_slope', 'reserved.autonomicInstabilitySlope');
  two(F + 'nightCVMeasuredMin', F + 'glucoseCoverage.measuredMin');
  if (dig(raw, Z + 'profile.labA1cGroundTruth') != null) two(Z + 'gmiVsLabA1c.gmi', G + 'gmi');
  two('recording.cadenceMin', 'timeseries.cadenceMin');
  two(D + 'totalCV', G + 'cv');
  if (has(Q + 'sensorSessions') && raw.quality.sensorSessions) out.push(['j:' + Q + 'sessionCount', 'j:#len|' + Q + 'sensorSessions']);
  if (exp.k)
    out.push(
      ['j:#len|timeseries.cells', 'k:rows'],
      ['k:n', 'j:' + G + 'n'],
      ['j:' + G + 'mean', 'k:mean'],
      ...(raw.quality.outOfRange?.below || raw.quality.outOfRange?.above
        ? []
        : [
            ['j:' + G + 'min', 'k:min'],
            ['j:' + G + 'max', 'k:max']
          ]),
      ...raw.timeseries.cells.map((c, i) => ['k:@' + c.tMs, 'j:timeseries.cells.' + i + '.v'])
    );
  return out;
};
export const reviewExports = (files) => exportsOf(files);
export const reviewPairs = () => [];
const KPI = {
  'Mean glucose': G + 'mean',
  GMI: G + 'gmi',
  'Time in Range': T + 'tir_70to180',
  'Time Below': '#sum|' + T + 'tbr1_54to69|' + T + 'tbr2_under54',
  'Time Above': '#sum|' + T + 'tar1_181to250|' + T + 'tar2_over250',
  CV: G + 'cv',
  MODD: V + 'modd',
  ADRR: V + 'adrr',
  'Dawn rise': PT + 'dawnPhenomenon.medianRiseMgdl'
};
export const reviewRules = [
  { at: /#glWhen/, t: /^(\w{3} \d+ \w{3}) – (\w{3} \d+ \w{3}) (\d{4})$/, to: ['j:#recDay|0', 'j:#recDay|1', 'j:#recDay|y'] },
  { at: /#glWhen/, t: /^(\w{3} \d+ \w{3}) (\d{4})$/, to: ['j:#recDay|0', 'j:#recDay|y'], idle: 'no made file of one day is loaded as an export' },
  {
    at: /grv-imp$/,
    t: R('^Mean #N m\\S+ · GMI[^\\d]*(?:\\(under 14 d\\) )?#N% · TIR #N% · CV #N%'),
    to: ['Mean glucose', 'GMI', 'Time in Range', 'CV'].map((l) => 'j:' + (KPI[l] || '#no name for ' + l))
  },
  { at: /grv-imp$/, skip: LIMIT },
  { at: /k-lab$/, skip: LIMIT },
  { at: /#glKey(In|Low|High)/, skip: LIMIT },
  { at: /(#agpSection|#ppgrSection)/, skip: LIMIT },
  { at: /#gangCount/, shown: false, skip: 'empty tile behind the card of the loaded export' },
  {
    at: /k-val$/,
    t: R('^#N%?$'),
    to: (x) => {
      const l = x.box.split(' | ')[0].replace(' (under 14 d)', '');
      return ['j:' + (KPI[l] || '#no name for ' + l)];
    }
  },
  { at: TL, t: /^(\d{4}-\d\d-\d\d) \d\d:/, to: (x, m, T) => ['j:#evDate|' + nth(x, T, TL)] },
  { at: TL, t: / (\d\d:\d\d:\d\d)$/, to: (x, m, T) => ['j:#ev|' + nth(x, T, TL) + '|t'] },
  { at: /tl-conf$/, t: R('^conf #N'), to: (x, m, T) => ['j:#ev|' + nth(x, T, TL) + '|conf'] },
  { at: /(grv-meta|grv-disc)/, t: /(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)/, to: ['j:#provTime'] },
  { at: /(grv-meta|grv-disc)/, skip: 'version of the export' },
  { at: /k-sub$/, skip: LIMIT },
  { at: /(select>option|scope-legend>span)$/, skip: SET },
  { at: /(dxp-|prof-|#profile|#calibRow)/, skip: NORM },
  { at: /#mealCard|#mealSeed/, skip: LIMIT },
  { at: /(version-badge|logo-sub|\.dxl|privacy-card)/, skip: 'version, license or source' },
  { at: /(#srbScore|#srbNote|#sidebarDataInfo)/, shown: false, skip: 'empty tile behind the card of the loaded export' }
];
export const META = /(^|\.)(schema|kernel|reserved\.doc)(\.|$)|tMs$|EpochMs$|t0Ms$|startMs$|endMs$|peakMs$|atMs$/;
export const EXPORTS = { json: 'JSON', csv: 'summary CSV', clean: 'cleaned CSV' };
