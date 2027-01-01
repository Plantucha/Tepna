// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The table of names of HRVDex: which export field holds each number of the page. Page of origin/main fe34635008.
import { csvRows, dig } from '../compare.mjs';
const N = '([-−+]?\\d[\\d,]*(?:\\.\\d+)?|[—–])';
const R = (s, f = '') => new RegExp(s.replaceAll('#N', N), f);
const MON = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' '),
  WD = 'Sun Mon Tue Wed Thu Fri Sat'.split(' ');
const iso = (ms) => new Date(ms).toISOString(),
  ymd = (ms) => iso(ms).slice(0, 10),
  mdy = (ms) => `${MON[new Date(ms).getUTCMonth()]} ${new Date(ms).getUTCDate()}, ${iso(ms).slice(2, 4)}`,
  when = (ms) => mdy(ms) + ' ' + iso(ms).slice(11, 16);
const num = (v) => v.filter((x) => typeof x === 'number' && Number.isFinite(x)),
  avg = (v) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null),
  med = (v) => {
    const s = [...v].sort((a, b) => a - b),
      h = s.length >> 1;
    return s.length ? (s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2) : null;
  };
const sd = (v) => {
  const m = avg(v);
  return v.length > 1 ? Math.sqrt(v.reduce((a, x) => a + (x - m) ** 2, 0) / (v.length - 1)) : null;
};

/** The columns of the full table, in the order of the page: field of the series JSON, column of the CSV. The first column is the date. */
export const COLS = [
  null,
  ['d_cv_calc', 'CV%'],
  ['_stress', 'Stress'],
  ['_energy', 'Energy'],
  ['_sdnn', 'SDNN'],
  ['_rmssd', 'rMSSD'],
  ['d_lnrmssd', 'ln(rMSSD)'],
  ['d_si', 'Baevsky SI'],
  ['d_rmssd_sdnn', 'rMSSD/SDNN'],
  ['d_lfhf', 'LF/HF'],
  ['d_hfnu', 'HFnu'],
  ['d_lfnu', 'LFnu'],
  ['d_vlf_pct', 'VLF%'],
  ['d_svi', 'SVI'],
  ['d_spectral_ent', 'SpectralEnt'],
  ['d_ans_load', 'ANS Load'],
  ['d_vei', 'VEI'],
  ['d_pti', 'PTI'],
  ['d_ari', 'Recov Index'],
  ['d_ari_n', 'Recov Index n'],
  ['d_sdnn_z', 'SDNN Z'],
  ['d_stress_mean7', 'Stress 7d mean'],
  ['d_stress_mean7_n', 'Stress 7d n'],
  ['d_rmssd7_n', 'rMSSD 7d n'],
  ['d_rmssd7_beats_n', 'rMSSD 7d beats n'],
  ['d_stress_ac_n', 'Stress AC n'],
  ['d_pnn50_7_n', 'pNN50 7d n'],
  ['d_rmssd_cv7', 'rMSSD CV%'],
  ['d_bap', 'BAP (full)'],
  ['d_hile', '⚑ Hi-Stress'],
  ['d_sd1', 'SD1 (ms)'],
  ['d_sd2', 'SD2 (ms)'],
  ['d_sd1_sd2', 'SD1/SD2'],
  ['d_cvi', 'CVI'],
  ['d_csi', 'CSI'],
  ['d_abs', 'ABS'],
  ['d_efc', 'EFC'],
  ['d_crs', 'Resilience'],
  ['d_sfd', 'Stress-Focus Δ'],
  ['d_focus_eff', 'Focus Eff'],
  ['d_otr', 'OTR Index'],
  ['d_rmssd_circ', 'rMSSD Circ.Adj'],
  ['d_nn50', 'NN50 est.'],
  ['d_dfa_proxy', 'DFA α1~'],
  ['d_plaw', 'Power Slope'],
  ['d_vlf_hf', 'VLF/HF'],
  ['d_sai', 'Spec.Asym'],
  ['d_pns_eff', 'PNS Eff'],
  ['d_rsa', 'RSA Proxy'],
  ['d_vo2_base', 'VO2 Base'],
  ['d_vo2_hrv', 'VO2 HRV-adj'],
  ['d_vo2_roll7', 'VO2 7d Avg'],
  ['d_vo2_delta', 'VO2 Delta GT'],
  ['d_vo2_cat', 'VO2 Category'],
  ['d_cai', 'CAI (ms)'],
  ['d_welfare', 'Welfare Idx'],
  ['d_rmssd_delta_pct', 'rMSSD Δ% ¹'],
  ['d_hrv_momentum_n', 'HRV Momentum n'],
  ['d_hrv_momentum', 'HRV Momentum'],
  ['d_recovery_debt', 'Recov Debt 14d'],
  ['d_recovery_debt_n', 'Recov Debt n']
];
const CSVOF = Object.fromEntries(COLS.slice(1)),
  WORDS = new Set(['d_vo2_cat']);
/** Field of the series JSON → field of a row of `measurements` in the bus JSON. The first six exist in both. */
const BUS = {
  _rmssd: 'rmssd',
  _sdnn: 'sdnn',
  d_sd1: 'sd1',
  d_sd2: 'sd2',
  _stress: 'composites.stress',
  _energy: 'composites.energy',
  _hrv: 'composites.hrvScore',
  _coherence: 'composites.coherence',
  _hr: 'hr'
};
const X = 'crossNight.metrics.';

let CUR = null; // the exports of the state in work
export function exportsOf(files) {
  const raw = JSON.parse(files.json),
    also = new Set(),
    use = (p) => also.add('j:' + p),
    M = raw.measurements || [],
    S = files.series ? JSON.parse(files.series) : null,
    C = files.csv ? csvRows(files.csv) : null;
  const sec = (ms) => Math.floor(ms / 1000) * 1000,
    bus = new Map(M.map((m) => [sec(m.tMs), m])),
    T = (S || []).map((r) => Date.parse(r.date + 'T' + r.time + 'Z')),
    ser = new Map((S || []).map((r, i) => [T[i], r]));
  /* The page draws its tiles from the newest row before 10:00, or from the newest row when fewer than three rows are that early (hrvKpiRows). */
  const early = T.filter((t) => new Date(t).getUTCHours() < 10),
    tile = early.length >= 3 ? early : T,
    kpi = tile.at(-1),
    prev = tile.at(-2),
    newest = M.length ? sec(M.at(-1).tMs) : undefined,
    at = (w) => (w === 'kpi' ? kpi : w === 'prev' ? prev : w === 'new' ? newest : w === 'end' ? GT.at(-1) : +w);
  const busOf = (w, p) => {
    use('measurements.*.' + p);
    const m = bus.get(at(w));
    return m === undefined ? undefined : dig(m, p);
  };
  const evs = [...(raw.ganglior_events || [])].sort((a, b) => a.tMs - b.tMs),
    all = (p) => {
      use('measurements.*.' + p);
      return num(M.map((m) => dig(m, p) ?? null));
    };
  const wk = (k) => {
    const g = new Map();
    G.forEach((r, i) => {
      if (Number.isFinite(r[k])) {
        const d = new Date(GT[i]).getUTCDay();
        g.set(d, [...(g.get(d) || []), r[k]]);
      }
    });
    return [...g].map(([d, v]) => ({ d: WD[d], m: avg(v), n: v.length })).sort((a, b) => b.m - a.m);
  };
  const mon = (name) => S.map((r, i) => ({ r, day: ymd(T[i]), i })).filter(({ i }) => MON[new Date(T[i]).getUTCMonth()] + ' ' + String(new Date(T[i]).getUTCFullYear()).slice(2) === name);
  const kept = new Set((raw.crossNight?.series || []).map((q) => sec(q.t0Ms))),
    G = (S || []).filter((q, i) => kept.has(T[i])),
    GT = T.filter((t) => kept.has(t));
  const hist = (k) => {
    const v = num(G.map((q) => q[k]));
    return { mean: avg(v), median: med(v), sd: sd(v), n: v.length };
  };
  const pear = (a, b) => {
    const v = G.map((r) => [r[a], r[b]]).filter((q) => q.every(Number.isFinite)),
      ma = avg(v.map((q) => q[0])),
      mb = avg(v.map((q) => q[1]));
    const s = (f) => v.reduce((x, q) => x + f(q), 0);
    return { n: v.length, r: v.length < 3 ? null : s((q) => (q[0] - ma) * (q[1] - mb)) / Math.sqrt(s((q) => (q[0] - ma) ** 2) * s((q) => (q[1] - mb) ** 2)) };
  };
  const sp = {
    m: (w, p) => busOf(w, p),
    diff: (p) => {
      const a = busOf('kpi', p),
        b = busOf('prev', p);
      return a === undefined || b === undefined ? undefined : a === null || b === null ? null : a - b;
    },
    abs: (p) => {
      const d = sp.diff(p);
      return d == null ? d : Math.abs(d);
    },
    len: (p) => dig(raw, p)?.length,
    day: (p) => {
      const v = dig(raw, p);
      return v == null ? v : ymd(v);
    },
    mdy: (p) => {
      const v = dig(raw, p);
      return v == null ? v : mdy(v);
    },
    refused: () => {
      use('measurements.*.valueReason');
      return M.filter((m) => m.valueReason != null).length;
    },
    unknown: () => M.filter((m) => m.valueReason == null && m.validity?.seams == null).length,
    noMx: () => {
      use('measurements.*.mxdmn');
      return M.filter((m) => m.mxdmn == null).length;
    },
    newWhen: () => iso(newest).slice(0, 16).replace('T', ' '),
    early: () => Math.round((100 * M.filter((m) => new Date(m.tMs).getUTCHours() < 10).length) / M.length),
    last: (p) => {
      use('measurements.*.' + p);
      return M.length ? dig(M.at(-1), p) : undefined;
    },
    mean: (p) => {
      const v = all(p);
      return v.length ? +avg(v).toFixed(1) : null;
    },
    rest: (n) => M.length - +n,
    own: (t, p) => {
      use('measurements.*.' + p);
      const m = M.find((x) => iso(x.tMs).slice(0, 16).replace('T', ' ') === t);
      return m === undefined ? undefined : p === '#when' ? t : dig(m, p);
    },
    other: () => {
      const r = raw.crossNight.rowSelection;
      return r.rowsGiven - r.rowsTrended - r.generatedExcluded;
    },
    evWhen: (i) => {
      use('ganglior_events.*.tMs');
      return evs[+i] === undefined ? undefined : iso(evs[+i].tMs).slice(0, 19).replace('T', ' ');
    },
    ev: (i, p) => {
      use('ganglior_events.*.' + p);
      return evs[+i] === undefined ? undefined : dig(evs[+i], p);
    },
    hrs: (p) => {
      use('measurements.*.hr');
      const night = raw.crossNight?.rowSelection?.rowClass === 'all-night',
        v = num(M.filter((m) => night || new Date(m.tMs).getUTCHours() < 10).map((m) => m.hr ?? null))
          .filter((q) => q > 30 && q < 120)
          .sort((a, b) => a - b);
      if (p === 'all') return num(M.map((m) => m.hr ?? null)).filter((q) => q > 30 && q < 120).length;
      return { n: v.length, mid: med(v), min: v[0], max: v.at(-1) }[p];
    },
    provTime: () => (raw.schema.provenance?.generated ?? raw.schema.generated).slice(0, 19).replace('T', ' ')
  };
  /* The points of a graph of two metrics: each drawn row that has both. The series JSON has no heart rate, and the bus JSON has it. */
  const dots = (a, b) =>
    GT.map((t, i) => ({ t, ...Object.fromEntries([a, b].map((k) => [k, k in CSVOF ? G[i][k] : dig(bus.get(t), BUS[k])])) })).filter((q) => Number.isFinite(q[a]) && Number.isFinite(q[b]));
  const spS = {
    kpiDay: () => ymd(kpi),
    kpiWhen: () => iso(kpi).slice(0, 16).replace('T', ' '),
    first: () => ymd(GT[0]),
    end: () => ymd(GT.at(-1)),
    span: () => Math.round((Date.parse(ymd(GT.at(-1))) - Date.parse(ymd(GT[0]))) / 864e5) + 1,
    held: () => new Set(GT.filter((t, i) => ['_rmssd', '_sdnn', '_stress', '_energy'].some((k) => Number.isFinite(G[i][k]))).map(ymd)).size,
    mod: (w) => {
      const r = ser.get(at(w));
      return r === undefined ? undefined : r.d_vo2_base > 0 && Number.isFinite(r.d_vo2_hrv) ? (r.d_vo2_hrv / r.d_vo2_base - 1) * 100 : null;
    },
    dot: (a, b, i, k) => dots(a, b).at(+i)?.[k],
    dotDay: (a, b, i) => {
      const t = dots(a, b).at(+i)?.t;
      return t === undefined ? undefined : MON[new Date(t).getUTCMonth()] + ' ' + new Date(t).getUTCDate();
    },
    kpiMD: () => MON[new Date(kpi).getUTCMonth()] + ' ' + new Date(kpi).getUTCDate(),
    when: (t) => (ser.has(+t) ? when(+t) : undefined),
    n: () => S.length,
    above: () => {
      const v = ser.get(newest)?.d_ari;
      return v == null ? v : Math.abs(v * 100 - 100);
    },
    diff: (k) => {
      const a = ser.get(kpi)?.[k],
        b = ser.get(prev)?.[k];
      return a === undefined || b === undefined ? undefined : a === null || b === null ? null : Math.abs(a - b);
    },
    move: (k) => {
      const a = ser.get(kpi)?.[k],
        b = ser.get(prev)?.[k];
      return a === undefined || b === undefined ? undefined : a === null || b === null ? null : a - b;
    },
    hist: (k, p) => hist(k)[p],
    pear: (a, b, p) => pear(a, b)[p],
    wk: (k, i, p) => {
      const l = wk(k);
      return (i === 'top' ? l[0] : l.at(-1))?.[p];
    },
    hile: (name, p) => {
      const v = mon(name).filter((q) => q.r.d_hile != null);
      return new Set((p === 'n' ? v : v.filter((q) => q.r.d_hile)).map((q) => q.day)).size;
    }
  };
  const call = (h, k) => {
    const [n, ...x] = k.slice(1).split('|');
    if (n === 'no') return undefined;
    if (!h[n]) throw Error('no helper ' + n);
    return h[n](...x);
  };
  const exp = { j: { raw, also, get: (k) => (k[0] === '#' ? call(sp, k) : dig(raw, k)) } };
  if (S)
    exp.s = {
      get: (k) => {
        if (k[0] === '#') return call(spS, k);
        const [w, f] = k.slice(1).split('|');
        const r = ser.get(at(w));
        return r === undefined ? undefined : r[f];
      }
    };
  if (C) {
    const h = C[0],
      by = new Map(C.slice(1).map((r) => [Date.parse(r[0] + 'T' + r[h.indexOf('Time')] + 'Z'), r]));
    exp.c = {
      head: h,
      by,
      get: (k) => {
        if (k === '#n') return by.size;
        const [w, f] = k.slice(1).split('|'),
          r = by.get(at(w)),
          i = h.indexOf(f);
        return r === undefined || i < 0 ? undefined : r[i];
      }
    };
  }
  CUR = { raw, exp, T, kpi, bus, whens: new Map(T.map((t) => [when(t), t])) };
  return exp;
}
/** One field of one row, in each export that holds it. `w` is a time, `kpi` for the row of the tiles, or `prev` for the row before it. */
const cellOf = (w, k) => [...(k in CSVOF ? ['s:@' + w + '|' + k, 'c:@' + w + '|' + CSVOF[k]] : []), ...(BUS[k] ? ['j:#m|' + w + '|' + BUS[k]] : [])];
/** The alerts read the newest row of the whole log (renderAlerts), and the tiles the newest early row of the view. */
const A = (k) => () => cellOf('new', k);
const K =
  (...ks) =>
  (x, m, T, g) =>
    cellOf('kpi', ks[g - 1]);
const j =
    (...ps) =>
    (x, m, T, g) =>
      [].concat(ps[g - 1]).map((p) => 'j:' + p),
  s =
    (...ps) =>
    (x, m, T, g) =>
      [].concat(ps[g - 1]).map((p) => 's:' + p);
/** The place of a text in the list of texts with the same path. */
const nth = (x, T, re) => T.slice(0, T.indexOf(x) + 1).filter((y) => re.test(y.at)).length - 1;

const NAME = {
  'HRV Score': '_hrv',
  SDNN: '_sdnn',
  rMSSD: '_rmssd',
  Stress: '_stress',
  'Energy (Welltory)': '_energy',
  'Baevsky SI': 'd_si',
  'LF/HF': 'd_lfhf',
  'ANS Load': 'd_ans_load',
  'rMSSD vs baseline': 'd_ari',
  Coherence: '_coherence',
  'SDNN Z-score': 'd_sdnn_z',
  'SD1/SD2': 'd_sd1_sd2',
  'Toichi CVI': 'd_cvi',
  'Toichi CSI': 'd_csi',
  'EFC Index': 'd_efc',
  'VO2max Est': 'd_vo2_hrv',
  'VO2 7d Avg': 'd_vo2_roll7',
  ABS: 'd_abs',
  'VEI (rMSSD/HR)': 'd_vei',
  CAI: 'd_cai',
  'Restoration Index': 'd_welfare',
  'HRV Momentum': 'd_hrv_momentum',
  'Low rMSSD days': 'd_recovery_debt',
  'DFA α1': 'd_dfa_proxy',
  'Spectral Ent': 'd_spectral_ent',
  'HF n.u.': 'd_hfnu',
  PTI: 'd_pti',
  'SNS/PSNS over pNN50': 'd_otr',
  'Resting HR': '_hr',
  Energy: '_energy',
  'Baevsky stress index': 'd_si',
  'ln(rMSSD)': 'd_lnrmssd',
  CV: 'd_cv_calc',
  'rMSSD ÷ SDNN': 'd_rmssd_sdnn',
  SD1: 'd_sd1',
  SD2: 'd_sd2',
  '√(SD1 × SD2)': 'd_cai',
  'rMSSD ÷ heart rate': 'd_vei',
  'rMSSD adjusted for the time of day': 'd_rmssd_circ',
  'rMSSD ÷ (SDNN × pNN50)': 'd_pns_eff',
  'Change from the day before': 'd_rmssd_delta_pct',
  '7-day CV of rMSSD': 'd_rmssd_cv7',
  'HF share of power without VLF': 'd_hfnu',
  'LF share of power without VLF': 'd_lfnu',
  'VLF share of total power': 'd_vlf_pct',
  'ln(LF) − ln(HF)': 'd_svi',
  'Spectral entropy': 'd_spectral_ent',
  'VLF/HF': 'd_vlf_hf',
  'Spectral asymmetry': 'd_sai',
  'Autonomic balance score': 'd_abs',
  'Cardiac vagal index (Toichi)': 'd_cvi',
  'Cardiac sympathetic index (Toichi)': 'd_csi',
  '1 − 0.5 × SD1/SD2': 'd_dfa_proxy',
  'Power slope': 'd_plaw',
  'RSA estimate': 'd_rsa',
  'NN50 estimate': 'd_nn50',
  'Energy, focus and coherence score': 'd_efc',
  '7-day mean of stress': 'd_stress_mean7',
  'Stress − Focus': 'd_sfd',
  'Focus ÷ sympathetic score': 'd_focus_eff',
  'Autonomic load score': 'd_ans_load',
  'Parasympathetic score × rMSSD': 'd_pti',
  'Sympathetic ÷ parasympathetic score, over pNN50': 'd_otr',
  'Energy × coherence ÷ stress': 'd_welfare',
  'Coherence × rMSSD × pNN50 ÷ stress': 'd_crs',
  'VO₂max, estimated': 'd_vo2_hrv',
  'VO₂max, from heart rate only': 'd_vo2_base',
  'VO₂max, mean of 7 days': 'd_vo2_roll7',
  'Difference from your test': 'd_vo2_delta',
  'Baevsky adaptation potential': 'd_bap'
};
/* Tiles and charts of a metric that no export names. */
const NOT_OUT =
  /^(7-day mean of ln\(rMSSD\)|pNN50 slope over 7 days|LF \+ HF, part of total power|High-stress and low-energy days|Energy − Stress|Stress, day to day correlation|Autonomic modulation score|Coherence × Energy(, ÷ 100)?|LF\/HF with the two Welltory scores|Heart rate ÷ SDNN|BMI|Mean arterial pressure|Range of the beat intervals ÷ their mean|Stress ÷ coherence, × 100)( \||$)/;
/* Charts with a title that is not the name of the tile, and the lines of the charts with more than one line. */
const CHART = {
    'CV, in %': 'd_cv_calc',
    '√(SD1 × SD2), in ms': 'd_cai',
    'rMSSD ÷ (SDNN × pNN50), × 100': 'd_pns_eff',
    '7-day CV of rMSSD, in %': 'd_rmssd_cv7',
    'Change from the day before, in %': 'd_rmssd_delta_pct',
    'VLF share of total power, in %': 'd_vlf_pct',
    'Parasympathetic score × rMSSD, ÷ 100': 'd_pti',
    'Coherence × rMSSD × pNN50 ÷ stress, ÷ 1000': 'd_crs',
    'Sympathetic ÷ parasympathetic score, over pNN50, × 100': 'd_otr',
    'Difference from your test, in ml/kg/min': 'd_vo2_delta'
  },
  LINE = {
    'rMSSD, ms': '_rmssd',
    'ln(rMSSD)': 'd_lnrmssd',
    'HRV Score, no unit': '_hrv',
    'SDNN, ms': '_sdnn',
    'adjusted, ms': 'd_rmssd_circ',
    HF: 'd_hfnu',
    LF: 'd_lfnu',
    '7-day mean': 'd_stress_mean7',
    'Days with a score': 'd_stress_mean7_n',
    'Heart rate only': 'd_vo2_base',
    'With rMSSD': 'd_vo2_hrv'
  },
  DOTS = { 'One index against the other': ['d_csi', 'd_cvi'], 'Resting HR against VO₂max': ['_hr', 'd_vo2_hrv'], 'Two metrics': ['_rmssd', '_sdnn'] },
  COUNT = {
    'VO₂max, mean of 7 days': null,
    '7-day mean of stress': 'd_stress_mean7_n',
    'Low rMSSD days': 'd_recovery_debt_n',
    'HRV Momentum': 'd_hrv_momentum_n',
    'Stress, day to day correlation': 'd_stress_ac_n',
    'pNN50 slope over 7 days': 'd_pnn50_7_n',
    '7-day CV of rMSSD': 'd_rmssd7_n',
    'rMSSD vs baseline': 'd_ari_n'
  };
const title = (x) => x.box.split(' | ')[0],
  chartOf = (x) => CHART[title(x)] || NAME[title(x)],
  lineOf = (x) => {
    const l = String(x.before).trim();
    return title(x) === 'VO₂max, in ml/kg/min' && l === '7-day mean' ? 'd_vo2_roll7' : LINE[l] || NAME[l];
  },
  /* The cells of the newest recording that the charts draw. */
  endCells = (k, x) => (k ? cellOf('end', k) : ['j:#no name for ' + title(x).slice(0, 40)]);
const named = (x) => {
  const l = x.box.split(' | ').find((k) => Object.hasOwn(NAME, k));
  return l ? cellOf('kpi', NAME[l]) : ['j:#no name for ' + x.box.slice(0, 40)];
};
const change = (x) => {
  const k = NAME[x.box.split(' | ')[0]];
  return !k ? ['j:#no name for ' + x.box.slice(0, 40)] : [...(k in CSVOF ? ['s:#diff|' + k] : []), 'j:#abs|' + BUS[k]];
};
const HIST = { 'rMSSD (ms)': '_rmssd' },
  PAIR = { 'rMSSD vs SDNN': ['_rmssd', '_sdnn'] };
const hk = (x) => HIST[x.box.split(' · ')[0]],
  pk = (x) => PAIR[x.box.replaceAll(' | ', ' ').split(' · ')[0]];
const LIMIT = 'limit, unit or method',
  NORM = 'norm table or profile field',
  SET = 'setting of the page',
  LIT = 'literature or method';
const rowOf = (x) => CUR.whens.get(x.row.replace(/ · synthetic$/, '')),
  OLD = 'no export has a name for it';

/* The range that stands before a value of the summary names its line. */
const SUM = { 'range 0.4–2.5': 'd_lfhf', 'range below 150': 'd_si', 'range to 2.10': 'd_bap' },
  sumOf = (x, T) => SUM[(T[T.indexOf(x) - 1]?.t || '').replace(/^far outside, /, '')];

export const rules = [
  // ── the words after an export and after a load ──
  {
    at: /(#statusBar|#said>)/,
    t: R('Added #N measurements? — #N total · (\\d{4}-\\d\\d-\\d\\d) – (\\d{4}-\\d\\d-\\d\\d)'),
    g0: 2,
    to: j('', 'recording.measurements', '#day|recording.firstTMs', '#day|recording.lastTMs')
  },
  { at: /(#statusBar|#said>)/, t: R('Added #N measurements?'), none: 'rows of the last file of the load' },
  { at: /(#statusBar|#said>)/, t: R('(?:from|event from) #N measurements?'), to: j('recording.measurements') },
  { at: /(#statusBar|#said>)/, skip: 'words of the page' },
  // ── the loaded set ──
  { at: /#sidebarDataInfo/, t: R('^#N sessions'), to: j('recording.measurements') },
  { at: /#sidebarDataInfo/, t: /^(\d{4}-\d\d-\d\d) → (\d{4}-\d\d-\d\d)$/, to: j('#day|recording.firstTMs', '#day|recording.lastTMs') },
  { at: /#sidebarDataInfo/, t: R('• #N metrics'), skip: 'count of the metrics of the app' },
  {
    at: /(#profileAutoText|#inferBanner)/,
    t: R('#N measurements? over #N days?(?:, #N generated)?'),
    to: j('recording.measurements', 'recording.spanDays', 'crossNight.rowSelection.generatedExcluded')
  },
  { at: /#profileAutoText/, t: /^(\w{3} \d+, \d\d) – (\w{3} \d+, \d\d)$/, to: j('#mdy|recording.firstTMs', '#mdy|recording.lastTMs') },
  { at: /#inferBanner/, t: R('· #N% morning'), to: j('#early') },
  { at: /#inferBanner/, before: 'Resting HR:', t: R('^#N bpm$'), to: j(['#hrs|mid', X + 'hrRest.central.median']) },
  { at: /#inferBanner/, before: 'Range of these:', t: /^([\d.]+)–([\d.]+) bpm$/, to: j(['#hrs|min', X + 'hrRest.central.min'], ['#hrs|max', X + 'hrRest.central.max']) },
  { at: /#inferBanner/, before: 'Max HR observed:', t: R('^#N bpm$'), to: j(['#hrs|max', X + 'hrRest.central.max']) },
  { at: /#inferBanner/, t: R('^\\(#N morning or all-night(?: readings, #N generated)?'), to: j(['#hrs|n', X + 'hrRest.n'], 'crossNight.rowSelection.generatedExcluded') },
  { at: /#inferBanner/, t: R('^\\(n #N(?:, #N generated)?\\)'), to: j('#hrs|all', 'crossNight.rowSelection.generatedExcluded') },
  { at: /#inferBanner/, t: R(', #N needed'), skip: LIMIT },
  { at: /#ebScopeHint/, skip: SET },
  { at: /select>option$/, skip: SET },
  { at: /btn-group>\.btn$/, skip: SET },
  // ── the hero ──
  { at: /(#srbScore\.srb-score|\.readiness-score)$/, t: R('^#N$'), to: K('_hrv') },
  { at: /readiness-date-badge$/, t: /^\w{3}, (\w{3} \d+)$/, to: s('#kpiMD') },
  { at: /rs-val$/, t: R('^#N$'), to: named },
  { at: /readiness-note$/, t: R('HRV score of #N is'), to: K('_hrv') },
  { at: /readiness-note$/, skip: LIMIT },
  { at: /readiness-zone-chip$/, t: R('\\(#N measured days? of (?:\\d+)\\)'), to: K('d_hrv_momentum_n') },
  { at: /readiness-zone-chip$/, t: R('^Low rMSSD days #N/#N measured'), to: K('d_recovery_debt', 'd_recovery_debt_n') },
  { at: /readiness-zone-chip$/, skip: LIMIT },
  { at: /proj-value$/, t: R('^#N$'), to: K('_rmssd') },
  { at: /(pf-val|ps-val)$/, t: R('^#N(?: ms| %)?$'), to: named },
  { at: /(proj-factor|proj-subline|proj-)/, skip: LIMIT },
  // ── the tiles ──
  { id: 'tile', at: /kpi-val$/, t: R('^#N\\+?$'), to: named },
  { id: 'change', at: /kpi-delta$/, t: R('^[↑↓→] ?#N(?:ms)? vs prev'), to: change },
  { at: /kpi-sub$/, t: /(\d{4}-\d\d-\d\d)/, to: s('#kpiDay') },
  { at: /kpi-sub$/, box: /^HRV Momentum/, t: R('· n=#N$'), to: K('d_hrv_momentum_n') },
  { at: /kpi-sub$/, box: /^Low rMSSD/, t: R('· n=#N$'), to: K('d_recovery_debt_n') },
  { at: /kpi-sub$/, box: /^(SDNN Z-score|VO2 7d Avg)/, t: R('· n=#N$'), none: OLD },
  { at: /(kpi-sub|kpi-label)$/, skip: LIMIT },
  // ── the tiles of the views ──
  { at: /#tab-patterns.*ov-tv$/, box: /^Measurements/, t: R('^#N$'), to: s('#hist|_rmssd|n') },
  ...[
    ['median', 'median'],
    ['mean', 'mean'],
    ['spread', 'sd']
  ].map(([w, k]) => ({ at: /ov-tv$/, box: R('^rMSSD, ' + w + ' '), t: R('^#N$'), to: s('#hist|_rmssd|' + k) })),
  { at: /ov-tv$/, box: /^rMSSD against SDNN/, t: R('^#N$'), to: s('#pear|_rmssd|_sdnn|r') },
  { at: /ov-ts$/, box: /^rMSSD against SDNN/, t: R('^Pearson r, #N measurements?$'), to: s('#pear|_rmssd|_sdnn|n') },
  { at: /ov-tv$/, box: /^Part that rMSSD adds/, t: R('^#N$'), to: s('#mod|kpi') },
  { at: /ov-tv$/, box: NOT_OUT, t: R('^#N$'), none: OLD },
  { id: 'tile of a view', at: /ov-tv$/, t: R('^#N\\+?$'), to: named },
  {
    id: 'change on a tile',
    at: /ov-ts$/,
    t: R('#N(?: ms| bpm)? from the row before$'),
    to: (x) => {
      const k = NAME[title(x)];
      return !k ? ['j:#no name for ' + title(x)] : [...(k in CSVOF ? ['s:#move|' + k] : []), ...(BUS[k] ? ['j:#diff|' + BUS[k]] : [])];
    }
  },
  { at: /ov-ts$/, box: /^(VO₂max, mean of 7|7-day mean of ln|SDNN Z-score)/, t: R('#N days? with a value'), none: OLD },
  { at: /ov-ts$/, t: R('#N (?:days? with a (?:value|score)|with a value|days? read|days?$)'), to: (x) => (COUNT[title(x)] ? cellOf('kpi', COUNT[title(x)]) : ['j:#no name for ' + title(x)]) },
  { at: /ov-ts$/, box: /^(Mean arterial pressure|Difference from your test)/, skip: NORM },
  { at: /(ov-ts|ov-tl)$/, skip: LIMIT },
  // ── the charts ──
  { at: /\.now>small$/, t: /^(\d{4}-\d\d-\d\d)/, to: s('#end') },
  { at: /\.now>b$/, box: NOT_OUT, t: R('^#N$'), none: OLD },
  { at: /\.now>b$/, box: /^Part that rMSSD adds/, t: R('^#N$'), to: s('#mod|end') },
  { at: /\.now>b$/, when: (x) => DOTS[title(x)], t: R('^#N$'), to: (x) => ['s:#dot|' + DOTS[title(x)].join('|') + '|-1|' + DOTS[title(x)][1]] },
  { id: 'newest value of a chart', at: /\.now>b$/, t: R('^#N$'), to: (x) => endCells(chartOf(x), x) },
  { at: /\.lg>span>b$/, before: 'Energy − Stress', t: R('^#N$'), none: OLD },
  { at: /\.lg>span>b$/, before: '7-day mean of ln(rMSSD)', t: R('^#N$'), none: OLD },
  { at: /\.lg>span>b$/, before: 'ympathetic', t: R('^#N$'), none: OLD },
  { id: 'newest value of a line', at: /\.lg>span>b$/, t: R('^#N$'), to: (x) => endCells(lineOf(x), x) },
  {
    id: 'point',
    at: /\.b>title$/,
    t: R('^(?:(\\w{3} \\d+): )?#N, #N$'),
    to: (x, m, T, g) => {
      const d = DOTS[title(x)],
        i = T.filter((y) => /\.b>title$/.test(y.at) && title(y) === title(x)).indexOf(x);
      return !d ? ['j:#no name for ' + title(x)] : ['s:#dot' + (g === 1 ? 'Day' : '') + '|' + d.join('|') + '|' + i + (g === 1 ? '' : '|' + d[g - 2])];
    }
  },
  { at: /\.now>small$/, when: (x) => DOTS[title(x)], t: R('^at #N$'), to: (x) => ['s:#dot|' + DOTS[title(x)].join('|') + '|-1|' + DOTS[title(x)][0]] },
  { at: /(\.lg>span|tl-foot)$/, skip: LIMIT },
  { at: /\.bars>(?:text|\.ax-d2?)$/, skip: 'axis of a chart' },
  { at: /\.how>p$/, skip: LIT },
  { at: /\.scale>span$/, skip: 'axis of a chart' },
  // ── the lines about the loaded rows ──
  { at: /#hxSpan/, t: /^(\d{4}-\d\d-\d\d)(?: – (\d{4}-\d\d-\d\d))?$/, to: s('#first', '#end') },
  { at: /#hxNew/, t: /cards: (\d{4}-\d\d-\d\d \d\d:\d\d)/, to: s('#kpiWhen') },
  { at: /(#hxCover|#hxSummary)/, t: R('#N of #N days? ha(?:s|ve) a value(?: · #N refused)?'), to: (x, m, T, g) => ['s:#held', 's:#span', 'j:#refused'].slice(g - 1, g) },
  { at: /#hxSummary/, t: /row of (\d{4}-\d\d-\d\d \d\d:\d\d)/, to: s('#kpiWhen') },
  { at: /#hxSummary/, t: R('^For #N of #N rows?, no file says'), to: j('#unknown', 'recording.measurements') },
  // rMSSD has no range before it (#33459). It is the only line of the summary in ms.
  { id: 'summary-rmssd', at: /#hxSummary.*row>b$/, t: R('^#N ms$'), to: () => cellOf('kpi', '_rmssd') },
  { id: 'summary', at: /#hxSummary.*row>b$/, t: R('^#N$'), to: (x, m, T) => (sumOf(x, T) ? cellOf('kpi', sumOf(x, T)) : ['j:#no name for the line']) },
  { at: /#hxSummary/, skip: LIMIT },
  { at: /#hxPairs/, t: R('behind a value is #N\\.'), none: 'count of a relation of two metrics' },
  { at: /#hxPairs/, t: R('#N pairs? ha(?:s|ve) no value'), none: 'count of a relation of two metrics' },
  { at: /(#srbNote|readiness-tier)/, skip: LIMIT },
  // ── the alerts ──
  { at: /#alertPanel.*strong$/, t: R('^No MxDMn ratio for #N of #N row'), to: j('#noMx', 'recording.measurements') },
  { at: /#alertPanel.*strong$/, t: R('^High Stress #N$'), to: A('_stress') },
  { at: /#alertPanel.*strong$/, t: R('^Low Energy \\(Welltory\\) #N$'), to: A('_energy') },
  { at: /#alertPanel.*strong$/, t: R('^Baevsky SI #N$'), to: A('d_si') },
  { at: /#alertPanel.*strong$/, t: R('^VLF #N% of'), to: A('d_vlf_pct') },
  { at: /#alertPanel.*strong$/, t: R('^rMSSD vs baseline #N$'), to: A('d_ari') },
  { at: /#alertPanel.*strong$/, t: R('^SDNN Z-score #N$'), to: A('d_sdnn_z') },
  { at: /#alertPanel.*alert>span$/, t: /score of (\d{4}-\d\d-\d\d \d\d:\d\d) exceeds/, to: j('#newWhen') },
  { at: /#alertPanel.*alert>span$/, t: R('is #N% (?:above|below)'), to: s('#above') },
  { at: /#alertPanel.*alert>span$/, box: /rMSSD/, t: R('\\(#N measured days? of'), to: A('d_ari_n') },
  { at: /#alertPanel.*alert>span$/, box: /SDNN Z/, t: R('\\(#N measured days? of'), none: OLD },
  { at: /#alertPanel/, t: /^(—)$/, skip: 'dash of a sentence' },
  { at: /#alertPanel/, skip: LIMIT },
  // ── the counts of the views ──
  { at: /#hileCounts/, t: R('(\\w{3} \\d\\d): #N of #N days with scores', 'g'), g0: 2, to: (x, m, T, g) => ['s:#hile|' + m[1] + '|' + (g === 2 ? 'k' : 'n')] },
  { at: /#hileCounts/, skip: 'name of a month' },
  { at: /#camqCounts/, t: R('^#N scores?:'), none: 'count of the vagal score' },
  { at: /#camqCounts/, t: R('#N from \\d of \\d', 'g'), none: 'count of the vagal score' },
  { at: /#camqCounts/, t: R('correction: #N\\.'), none: 'count of the vagal score' },
  { at: /#camqCounts/, skip: LIMIT },
  { at: /#chartRowsNote/, t: R('draw #N recordings?'), to: j('crossNight.rowSelection.rowsTrended') },
  { at: /#chartRowsNote/, t: R('#N recordings? with a different kind'), to: j('#other') },
  { at: /#chartRowsNote/, t: R('#N recordings? that a generator'), to: j('crossNight.rowSelection.generatedExcluded') },
  {
    at: /#histStats/,
    t: R('μ #N · median #N · σ #N · n #N'),
    to: (x, m, T, g) => (hk(x) ? ['s:#hist|' + hk(x) + '|' + ['mean', 'median', 'sd', 'n'][g - 1]] : ['j:#no name for ' + x.box.slice(0, 30)])
  },
  { at: /#corrStats.*strong$/, t: R('^#N$'), to: (x) => (pk(x) ? ['s:#pear|' + pk(x).join('|') + '|r'] : ['j:#no name for ' + x.box.slice(0, 30)]) },
  { at: /#corrStats/, t: R('· n #N$'), to: (x) => (pk(x) ? ['s:#pear|' + pk(x).join('|') + '|n'] : ['j:#no name for ' + x.box.slice(0, 30)]) },
  {
    at: /#wdStats/,
    t: R('^\\(#N, n #N\\)'),
    to: (x, m, T, g) => (hk(x) ? ['s:#wk|' + hk(x) + '|' + (nth(x, T, /#wdStats/) % 2 ? 'low' : 'top') + '|' + 'mn'[g - 1]] : ['j:#no name for ' + x.box.slice(0, 30)])
  },
  { at: /#corrHeatmap.*td$/, not: /th$/, t: /^([-−]?\.?\d+(?:\.\d+)?|—)$/, none: 'relation of two metrics in the view' },
  { at: /#corrHeatmap/, skip: 'name of a metric' },
  { at: /#corrSameNumber/, skip: LIT },
  { at: /#tableCount/, t: R('^#N of #N readings?'), to: () => ['s:#n', 'c:#n'] },
  // ── the full table ──
  { at: /#tableHead/, skip: 'name of a column' },
  { id: 'when', at: /#tableBody.*td$/, col: 0, t: /^(\w{3} \d+, \d\d \d\d:\d\d)/, to: (x) => (rowOf(x) ? ['s:#when|' + rowOf(x)] : ['j:#no name for ' + x.row]) },
  { id: 'table', at: /#tableBody/, when: (x) => x.col > 0 && x.col < COLS.length, t: R('^#N ?(?:%|ms)?$'), to: (x) => (rowOf(x) ? cellOf(rowOf(x), COLS[x.col][0]) : ['j:#no name for ' + x.row]) },
  // ── the profile and the texts around the results ──
  { at: /prof-derived-item$/, t: R('^~?#N'), none: 'computed from the profile' },
  { at: /(dxp-|prof-|pd-group|#profile|#dexProfilePanel)/, skip: NORM },
  { at: /chart-card>(p|h4)|chart-card.*(legend|chart-)/, skip: 'axis or method of a chart' },
  { at: /(version-badge|logo-sub|page-sub|top-badge|\.dxl|privacy-card)/, skip: 'version, license or source' }
];
/** Each cell of the CSV against the same field of the series JSON, and each value of both that the bus JSON holds too. */
export const pairs = (exp) => {
  const out = [],
    { T, bus } = CUR;
  for (const t of T) {
    if (exp.s && exp.c) for (const [k, c] of COLS.slice(1)) if (!WORDS.has(k)) out.push(['c:@' + t + '|' + c, 's:@' + t + '|' + k]);
    if (bus.has(t)) for (const k of ['_rmssd', '_sdnn', 'd_sd1', 'd_sd2', '_stress', '_energy']) if (dig(bus.get(t), BUS[k]) !== undefined) out.push(['j:#m|' + t + '|' + BUS[k], 's:@' + t + '|' + k]);
  }
  if (exp.s && exp.c) out.push(['c:#n', 's:#n']);
  out.push(['j:recording.measurements', 'j:#len|measurements'], ['j:recording.validity.n', 'j:recording.measurements']);
  return out;
};
export const reviewExports = (files) => exportsOf(files);
export const reviewPairs = () => [];
const KPI = {
  'HR (latest)': ['#last|hr'],
  'rMSSD (latest)': ['#last|rmssd'],
  'SDNN (latest)': ['#last|sdnn'],
  'Mean HR': ['#last|hr'],
  pNN50: ['#last|pnn50'],
  SD1: ['#last|sd1'],
  SD2: ['#last|sd2'],
  'Mean rMSSD': ['#mean|rmssd', X + 'rmssd.central.mean'],
  Measurements: ['recording.measurements']
};
const TL = /tl-t$/;
/** The place of the event: the count of the times up to this text. The time and the conf have the same path. */
const evOf = (x, T) => T.slice(0, T.indexOf(x) + 1).filter((y) => TL.test(y.at) && /^\d{4}-/.test(y.t)).length - 1;
export const reviewRules = [
  { at: /k-val$/, t: R('^#N$'), to: (x) => (KPI[x.box.split(' | ')[0]] || ['#no name for ' + x.box.slice(0, 30)]).map((p) => 'j:' + p) },
  { at: /(k-lab|k-sub)$/, skip: LIMIT },
  { at: /hrvrv-imp$/, t: R('^Latest rMSSD #N ms'), to: j('#last|rmssd') },
  { at: /hrvrv-imp$/, t: R('^SDNN #N ms'), to: j('#last|sdnn') },
  { at: /hrvrv-imp$/, t: R('^(?:mean HR|HR \\(latest\\)) #N bpm'), to: j('#last|hr') },
  { at: /hrvrv-imp$/, t: R('^window mean rMSSD #N ms'), to: j(KPI['Mean rMSSD']) },
  {
    at: /hrvrv-sub$/,
    t: R('^#N measurements? · #N days · (\\d{4}-\\d\\d-\\d\\d) → (\\d{4}-\\d\\d-\\d\\d)'),
    to: j('recording.measurements', 'recording.spanDays', '#day|recording.firstTMs', '#day|recording.lastTMs')
  },
  { at: /hrvrv-tbl.*td$/, col: 0, t: /^(\d{4}-\d\d-\d\d \d\d:\d\d)$/, to: (x) => ['j:#own|' + x.row + '|#when'] },
  ...['rmssd', 'sdnn', 'hr', 'pnn50'].map((p, i) => ({ at: /hrvrv-tbl.*td$/, col: i + 1, t: R('^#N$'), to: (x) => ['j:#own|' + x.row + '|' + p] })),
  { at: /hrvrv-tbl.*th$/, skip: 'name of a column' },
  { at: /hrvrv-none$/, t: R('^\\+ #N more'), to: j('#rest|16') },
  { at: TL, t: /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)$/, to: (x, m, T) => ['j:#evWhen|' + evOf(x, T)] },
  { at: TL, t: R('^conf #N$'), to: (x, m, T) => ['j:#ev|' + evOf(x, T) + '|conf'] },
  { at: /(hrvrv-meta|hrvrv-disc)/, t: /(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)/, to: ['j:#provTime'] },
  { at: /(hrvrv-meta|hrvrv-disc)/, skip: 'version of the export' },
  { at: /select>option$|btn-group>\.btn$/, skip: SET },
  { at: /(dxp-|prof-|pd-group|#profile|#dexProfilePanel)/, skip: NORM },
  { at: /(#tab-|alert-msg|chart-card|#corr|#tableHead)/, skip: LIT },
  { at: /(version-badge|logo-sub|page-sub|top-badge|\.dxl|privacy-card)/, skip: 'version, license or source' },
  { shown: false, skip: 'empty tile behind the card of the loaded export' }
];
export const META = /(^|\.)(schema|kernel|reserved\.doc)(\.|$)|tMs$|TMs$|EpochMs$|offsetMin$/;
export const EXPORTS = { json: 'JSON', csv: 'CSV', series: 'series JSON' };
