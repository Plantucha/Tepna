// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The rules of the Integrator page: which export field each number of the page states.
import { dig, csvRows } from '../compare.mjs';
const N = '([-−+]?\\d[\\d,]*(?:\\.\\d+)?|[—–])';
const R = (s, f = '') => new RegExp(s.replaceAll('#N', N), f);
const DAY = 864e5,
  MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const clock = (ms) => new Date(ms).toISOString().slice(11, 19),
  hm = (ms) => clock(ms).slice(0, 5),
  day = (ms) => new Date(ms).toISOString().slice(0, 10),
  md = (ms) => {
    const d = new Date(ms);
    return MON[d.getUTCMonth()] + ' ' + d.getUTCDate();
  };
const secs = (s) => s.split(':').reduce((a, v) => a * 60 + +v, 0);
const NODE = { 'Chest ECG': 'ECGDex', Optical: 'PpgDex', 'PAP device': 'CPAPDex', Ring: 'OxyDex', EEG: 'EEGDex', Glucose: 'GlucoDex', Movement: 'MotionDex', HRVDex: 'HRVDex', PulseDex: 'PulseDex' };
const SLP = {
  'ECG stage network': 'ecg-network',
  'EEG stage network': 'eeg-network',
  'Ring motion and pulse': 'ring',
  'Chest motion vote': 'chest-motion',
  'ECGDex posture': 'ecg-posture',
  'MotionDex posture': 'motion-posture',
  ECG: 'ecg-network',
  EEG: 'eeg-network'
};
const NO = (what) => ['j:#no name for ' + String(what).slice(0, 40).replace(/[*~]/g, ' ')];
const HEART = ['ECGDex', 'PpgDex', 'PulseDex'];
let CUR = null;
const conf = (r) => r.findings.filter((f) => f.type === 'confirmed_apnea_event');
const known = (r) => r.nodes.filter((n) => n.window && n.window.startMs != null && n.window.endMs != null);
const ov = (a, b) =>
    a?.window?.startMs == null || b?.window?.startMs == null || a.window.endMs == null || b.window.endMs == null
      ? null
      : Math.max(0, Math.min(a.window.endMs, b.window.endMs) - Math.max(a.window.startMs, b.window.startMs)) / 6e4,
  r1 = (v) => (v == null ? v : +v.toFixed(1));
/* The page takes a named gap off the shared time. The export states no gap, so such a night has no field for it. */
const gaps = () => (CUR.input || []).flat().some((x) => x?.recording?.coverage?.segments?.length > 1 && x.schema?.node !== 'HRVDex');
const pair = (a, b) => (a && b ? (gaps() ? undefined : r1(ov(a, b))) : undefined);
const HELP = {
  nConf: (r) => (r.confirmedApneaIndex == null && !conf(r).length ? null : conf(r).length),
  dips: (r) => (r.confirmedApneaIndex == null && !conf(r).length ? null : conf(r).length + r.unmatched.desat.length),
  surges: (r) => (r.confirmedApneaIndex == null && !conf(r).length ? null : conf(r).length + r.unmatched.surge.length),
  unD: (r) => r.unmatched.desat.length,
  unS: (r) => r.unmatched.surge.length,
  matchPct: (r) => {
    const n = conf(r).length + r.unmatched.desat.length;
    return n ? (100 * conf(r).length) / n : null;
  },
  ovh: (r) => {
    if (gaps()) return undefined;
    const o = known(r).filter((n) => n.node === 'OxyDex'),
      e = known(r).filter((n) => HEART.includes(n.node)),
      iv = [];
    for (const a of o) for (const b of e) if (ov(a, b) > 0) iv.push([Math.max(a.window.startMs, b.window.startMs), Math.min(a.window.endMs, b.window.endMs)]);
    iv.sort((p, q) => p[0] - q[0]);
    let m = 0,
      end = -Infinity;
    for (const [a, b] of iv) {
      m += Math.max(0, b - Math.max(a, end));
      end = Math.max(end, b);
    }
    return m ? m / 36e5 : null;
  },
  shp: (r) => {
    if (gaps()) return undefined;
    return HELP.ovh(r) == null ? null : 100;
  },
  nNodes: (r) => r.nodes.length,
  nMis: (r) => r.kernelAudit.mismatches.length,
  nFind: (r) => r.findings.length,
  pairsOv: (r) => {
    const k = known(r);
    let n = 0;
    for (let i = 0; i < k.length; i++) for (let j = i + 1; j < k.length; j++) if (ov(k[i], k[j]) > 0) n++;
    /* A pair with a file that has no date or no end was not measured, so a zero beside it is no answer. */
    return r.nodes.length < 2 || (!n && k.length < r.nodes.length) ? null : n;
  },
  pairsAll: (r) => {
    const k = r.nodes.length;
    return (k * (k - 1)) / 2;
  },
  mat: (r, k) => {
    const n = r.nodes.length,
      i = Math.floor(k / (n - 1));
    let j = k % (n - 1);
    if (j >= i) j++;
    const v = pair(r.nodes[i], r.nodes[j]);
    return v === 0 ? null : v;
  },
  pov: (r, a, b) =>
    pair(
      r.nodes.find((n) => n.label === a),
      r.nodes.find((n) => n.label === b)
    ),
  f: (r, i, k) => {
    const f = r.findings[+i];
    return f && dig(f, k);
  },
  note: (r, i) => norm(r.findings[+i]?.note),
  fclock: (r, i) => clock(conf(r)[+i].tMs),
  cclock: (r, i) => clock(conf(r)[+i]?.tMs ?? NaN),
  near: (r, t, k) => {
    const f = conf(r).find((x) => clock(x.tMs) === t);
    return f ? (k === 't' ? t : dig(f, k)) : null;
  },
  hour: (r, h) => conf(r).filter((f) => hm(f.tMs).slice(0, 2) === h).length,
  depth: (r, d) => conf(r).filter((f) => Math.floor(f.meta?.desatDepth) === +d).length,
  src: (r, sec, node, k) => {
    const s = r[sec]?.sources.find((x) => x.node === node);
    return s ? s[k] : null;
  },
  night: (r, sec, node, k) => {
    const s = (sec === 'heartRate' ? r.heartRate : r.respiration?.night)?.series.find((x) => x.node === node);
    return !s ? null : k === 'pct' ? (100 * s.n) / s.of : s[k];
  },
  hpair: (r, a, b, k) => {
    const s = r.heartRate?.pairs.find((x) => x.a === a && x.b === b);
    return s ? (k === 'abs' ? Math.abs(s.biasBpm) : s[k]) : r.heartRate?.pairs?.length ? undefined : null;
  },
  rpair: (r, a, k) => {
    const s = r.respiration?.night?.pairs?.find((x) => x.node === a);
    return s ? s[k] : null;
  },
  shift: (r) => Math.max(...(r.heartRate?.pairs ?? []).map((x) => x.maxShiftSec ?? 0)),
  hrv: (r, m, node) => {
    const b = r.hrvConsensus?.blocks?.[0];
    return b ? b[m].values.find((x) => x.node === node)?.v : undefined;
  },
  hrvN: (r, m) => r.hrvConsensus?.blocks?.[0]?.[m].values.length ?? null,
  hrvK: (r, m, k) => {
    const b = r.hrvConsensus?.blocks?.[0];
    return b ? b[m][k] : null;
  },
  ss: (r, sec, id, k) => {
    const s = r[sec]?.sources.find((x) => x.id === id);
    return !s ? null : k === 'windows' || k === 'scored' ? s[k] : s.scored ? (100 * (s.counts[k] ?? 0)) / s.scored : null;
  },
  sp: (r, list, a, b, k) => {
    const s = r.sleepSources?.[list]?.find((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a));
    return !s ? null : k === 'same' ? Math.round((s.n * s.agreePct) / 100) : s[k];
  },
  tog: (r, k) => r.sleepSources?.together?.[k] ?? null,
  at: (r, sec, t) => {
    const s = (sec === 'hr' ? r.heartRate?.series : r.respiration?.night?.series) ?? [],
      len = 300,
      q = secs(t);
    for (const x of s)
      for (const c of x.cells) {
        const c0 = secs(clock(c.tMs));
        if (q >= c0 && q < c0 + len) return sec === 'hr' ? c.bpm : c.brpm;
      }
    return null;
  },
  sk: (r, a, b, n, k) => r.clockSkew.pairs.filter((x) => x.a === a && x.b === b)[+n]?.[k],
  nSkew: (r) => (r.nodes.length < 2 ? null : r.clockSkew.pairs.length),
  nMoved: (r) => (r.nodes.length < 2 ? null : r.clockSkew.applied.length),
  nRate: (r) => r.clockSkew.rateSearch.pairs.filter((x) => x.reason == null).length,
  pn: (r, i, k) => {
    const n = r.deviceScoredAHI?.nights?.[+i];
    return n ? (k === 't' ? day(n.startMs) + ' ' + hm(n.startMs) : n[k]) : undefined;
  },
  npn: (r) => r.deviceScoredAHI?.nights?.length,
  bi: (r, k) => {
    const b = r.beatIntervals?.records.find((x) => x.night);
    return b ? dig(b, k) : null;
  },
  pb: (r, k) => {
    const b = r.periodicBreathing?.blocks?.[0];
    if (!b) return null;
    if (k === 'n') return b.nObservers;
    const s = b.sources.find((x) => x[k] != null);
    return s ? s[k] : null;
  },
  body: (r, w, k) => {
    const b = r.positional?.byBodyPosition;
    return b ? dig(b, w + '.' + k) : null;
  },
  win: (r) =>
    r.window?.start ? r.window.start + ' – ' + (r.window.start.slice(0, 10) === r.window.end.slice(0, 10) || r.window.endMs - r.window.startMs < DAY ? r.window.end.slice(11) : r.window.end) : null,
  nn: (r, l) => (r.heartRate?.sources.some((x) => x.node === NODE[l]) ? l : undefined),
  pos: (r, i, k) => {
    const c = r.posture?.sources?.[0]?.cells.filter((x) => x.cls)[+i];
    return !c ? undefined : k === 't' ? hm(c.tMs) : { supine: 'back', lateral: 'side', prone: 'front', upright: 'upright' }[c.cls];
  },
  bw: (r) => {
    const b = r.beatIntervals?.records.find((x) => x.night);
    return b ? b.windows - b.scored : undefined;
  },
  swt: (r) => r.findings.find((f) => f.type === 'sleep_wake_unreconciled')?.time.slice(11),
  tnote: (r, t) => norm(r.findings.find((f) => f.type === t)?.note),
  sameN: (r, i) => {
    const a = [...(r.sleepSources?.sources ?? []).map((s) => (100 * (s.counts.wake ?? 0)) / s.scored), ...(r.posture?.sources ?? []).map((s) => (100 * (s.counts.supine ?? 0)) / s.scored)].filter(
      (v) => v > 0
    );
    return a[+i];
  },
  share: (r, w, i) => {
    const s = (w === 'hr' ? r.heartRate : r.respiration.night).series[+i];
    return (100 * s.n) / s.of;
  },
  slprow: (r, i, k) => {
    const l = [...(r.sleepSources?.pairs ?? []), ...(r.sleepSources?.stagePairs ?? [])][+i];
    return l && l[k];
  },
  clk: (r, i, k) => r.clockSkew.pairs[+i]?.[k],
  undated: (r, k) => {
    const n = r.nodes.find((x) => x.dateUnknown);
    return n ? (n[k] ?? null) : undefined;
  },
  nUndated: (r) => r.nodes.filter((x) => x.dateUnknown).length,
  hero: (r, node, t) =>
    r.nodes
      .filter((x) => x.node === node && x.window)
      .map((n) => md(n.window.startMs) + ', ' + hm(n.window.startMs) + '–' + hm(n.window.endMs))
      .find((q) => q === t),
  lane: (r, node, i) => r.nodes.filter((n) => n.node === (node === 'wrist' ? 'PpgDex' : node) && n.date)[+i]?.date,
  start: (r, t) =>
    r.nodes
      .filter((n) => n.window)
      .map((n) => day(n.window.startMs) + ' ' + hm(n.window.startMs))
      .find((q) => q === t),
  chip: (r, node, i, k) => {
    const n = r.nodes.filter((x) => x.node === node && x.date)[+i];
    return !n ? undefined : k === 'span' ? hm(n.window.startMs) + '–' + hm(n.window.endMs) : k === 'date' ? n.date : n[k];
  },
  lab: (r, l) => r.nodes.find((n) => n.label === l)?.label,
  wtxt: (r, l) => {
    const n = r.nodes.find((x) => x.label === l);
    return n?.window ? md(n.window.startMs) + ' ' + hm(n.window.startMs) + '–' + hm(n.window.endMs) : null;
  },
  mis: (r, node) => (r.kernelAudit.mismatches.find((x) => x.node === node)?.hash === null ? '(none)' : r.kernelAudit.mismatches.find((x) => x.node === node)?.hash),
  rep: (r, d, k) => {
    const w = r.nodes.filter((n) => n.window && ['OxyDex', 'ECGDex', 'PpgDex', 'CPAPDex', 'MotionDex'].includes(n.node) && day(n.window.startMs - 432e5) === d).map((n) => n.window),
      a = Math.min(...w.map((q) => q.startMs)),
      z = Math.max(...w.map((q) => q.endMs));
    return !w.length ? undefined : k === 'from' ? hm(a) : k === 'to' ? hm(z) : new Date(a).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  },
  gn: (r) => r.findings.find((f) => f.type === 'glucose_autonomic_correlation')?.meta?.nNights,
  corr: (r) => r.handshakes?.glucodex_ready?.glucose_autonomic_correlation?.r ?? r.handshakes?.glucodex_ready?.glucose_autonomic_correlation ?? null
};
const norm = (s) => (s == null ? s : String(s).replace(/\s+/g, ' ').trim());
/* The loaded files: the night report states values of them, and the Integrator export has no field for those. */
const inp = (node, path) => {
  for (const x of CUR.input) {
    const one = Array.isArray(x) ? x : [x];
    for (const e of one) {
      const isO = e.odi4 && e.stats,
        n = e.schema?.node ?? (isO ? 'OxyDex' : null),
        t = e.recording?.startEpochMs ?? e.t0Ms;
      if (n === node && t != null && day(t - 432e5) === CUR.repDay) {
        const v = dig(e, path);
        if (v !== undefined) return v;
      }
    }
  }
  return undefined;
};
export const exportsOf = (files) => {
  const raw = JSON.parse(files.json),
    also = new Set(),
    input = files.input ? JSON.parse(files.input) : [],
    rows = files.csv ? csvRows(files.csv) : [];
  CUR = { raw, input, repDay: null, rows };
  const me = CUR;
  const get = (ref) => {
    if (ref[0] !== '#') return dig(raw, ref);
    const [n, ...a] = ref.slice(1).split('|');
    if (!HELP[n]) throw Error('no helper ' + n);
    return HELP[n](raw, ...a);
  };
  return {
    j: { raw, also, get },
    c: {
      raw: {},
      also: new Set(),
      get: (ref) => {
        const [i, k] = ref.split('|');
        const h = me.rows[0].indexOf(k);
        return h < 0 ? undefined : norm(me.rows[+i + 1]?.[h]);
      }
    },
    i: {
      raw: {},
      also: new Set(),
      get: (ref) => {
        const [node, path, d] = ref.split('|');
        me.repDay = d;
        CUR = me;
        return inp(node, path);
      }
    }
  };
};
const j =
  (...ps) =>
  (x, m, T, g) =>
    [].concat(ps[g - 1]).map((p) => 'j:' + p);
const same = (x, T, re = null) => T.filter((y) => y.at === x.at && (re ? re(y) : true)),
  ord = (x, T, re) => same(x, T, re).indexOf(x);
/* The marks of a chart in page order: the class of a mark follows the body position, so one chart has more than one path. */
const SEC = /^(\d\d:\d\d:\d\d)$/,
  LIE = /^(\d\d:\d\d) (back|side|front|upright)$/,
  mark = (x, T, id, re) => T.filter((y) => y.at.startsWith('#' + id) && /title$/.test(y.at) && re.test(y.t)).indexOf(x);
const first = (x) => x.box.split(' | ')[0];
const PO = 'the export has no field for it',
  NIGHTS = 'the Integrator export holds one fusion and no stored day summary',
  AX = 'axis of a chart',
  LIMIT = 'limit, unit or method',
  NAME = 'name of a value',
  LIC = 'version or license',
  SET = 'setting of the page';
/* The tiles: the first line of a tile names the value. */
const TILE = {
  'Confirmed apnea index': 'confirmedApneaIndex',
  'Confirmed events': '#nConf',
  'Desat match rate': '#matchPct',
  'Overlap coverage': '#shp',
  'Device-scored AHI': 'deviceScoredAHI.ahi',
  'Autonomic⟷glycemic': '#corr',
  'Confirmed breathing events': 'confirmedApneaIndex',
  'Heart rate': '#src|heartRate|ECGDex|bpm',
  'Breathing rate': 'respiration.consensusBrpm',
  'Shared time, two sources or more': 'window.overlapMin',
  'Oxygen dips with a heart answer': '#matchPct',
  'Periodic breathing': '#pb|n',
  'Heart rhythm and glucose': '#corr',
  'Rate on the back': '#body|supine|perHour',
  'Rate in other positions': '#body|other|perHour',
  'Back against other': 'positional.rateRatio',
  'Dips with an answer': '#nConf',
  'Heart surges with a dip': '#nConf',
  'Expected by chance': 'apneaNullModel.expectedConfirmed',
  'Shared time, oximeter and heart': '#ovh',
  'No position': 'positional.eventsNoPosition',
  'Heart rate, difference': '#hpair|ECGDex|PpgDex|biasBpm',
  'Breathing, spread': 'respiration.spreadBrpm',
  'Awake, REM, non-REM': '#sp|stagePairs|ecg-network|eeg-network|agreePct',
  'Sleep, beyond chance (κ)': '#sp|stagePairs|ecg-network|eeg-network|kappa',
  'Beat interval': '#bi|medianAbsMs',
  'Worst 5 minutes': '#bi|worstAbsMs',
  'rMSSD, ECG and strap': '#bi|night.dRmssdPct',
  'SDNN, ECG and strap': '#bi|night.dSdnnPct',
  'rMSSD, spread': '#hrvK|rmssd|divergencePct',
  'SDNN, spread': '#hrvK|sdnn|divergencePct',
  'Shared part of the time': '#shp',
  'Shared time, all sources together': 'window.intersectionMin',
  Recordings: '#nNodes',
  'Pairs with shared time': '#pairsOv',
  'Events, first start to last end': 'window.nEventsInWindow',
  'Clocks moved': '#nMoved',
  'Clock pairs tested with events': '#nSkew',
  'Smallest clock step that counts': 'matchWindow.unionPrefilterSec',
  'Files with another or no version mark': '#nMis',
  'Heart rate waves (CVHR)': '#pb|cvhrIndex',
  'Oxygen waves': '#pb|episodes'
};
const wind = (x) => (/rMSSD, middle/.test(first(x)) || first(x) === 'rMSSD' ? '#hrvK|rmssd|median' : /SDNN, middle/.test(first(x)) || first(x) === 'SDNN' ? '#hrvK|sdnn|median' : null);
const tile = (x) => {
  const n = first(x),
    d = n.match(/^(.+) − (.+)$/);
  if (n === 'Confirmed breathing events' || n === 'Confirmed apnea index') return ['j:confirmedApneaIndex'];
  if (d && NODE[d[1]] && NODE[d[2]]) return ['j:#hpair|' + NODE[d[1]] + '|' + NODE[d[2]] + '|biasBpm'];
  if (n === 'Awake or asleep') {
    const w = x.box.split(' | ').find((q) => /^(ECG|EEG|Ring) and /.test(q));
    if (!w) return ['j:#tog|none'];
    const [a, b] = w.split(' and ').map((q) => ({ ECG: 'ecg-network', EEG: 'eeg-network', Ring: 'ring' })[q]);
    return ['j:#sp|pairs|' + a + '|' + b + '|agreePct'];
  }
  const k = Object.hasOwn(TILE, n) ? TILE[n] : wind(x);
  return k ? ['j:' + k] : NO(n);
};
const hp = (x, k) => {
  const d = first(x).match(/^(.+) − (.+)$/);
  return ['j:#hpair|' + NODE[d[1]] + '|' + NODE[d[2]] + '|' + k];
};
const PN = R('(\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d): #N/h, #N min in common', 'g'),
  pn = (x, m, T, g) => {
    const i = [...x.t.matchAll(PN)].findIndex((q) => q.index === m.index);
    return ['j:#pn|' + i + '|' + ['t', 'ahi', 'overlapMin'][g - 1]];
  };
const tid = (id) => new RegExp('#' + id + '(?=[.>]|div|span|a$|$)'),
  eT = (T) => T.find((y) => /#eTb$/.test(y.at))?.t ?? '—';
const SVGAX = /#(inRule|near|perh|depth|dd|conf|rate|hours|ratio|bi|hr0|rm|sd|hr3|hrd|rs3|slp|win|pos|t[1-5]|sc[12]|heat|cov|sameSpan|inBody)\b.*(text|span|\.t|\.b|tl-2nd)$/;
const cellNode = (x) => x.row.split(',')[0].trim();
const isMore = (x) => /start \d{4}/.test(x.row);
const ser = (sec, k) => (x) => ['j:#night|' + sec + '|' + cellNode(x) + '|' + k];
const nextT = (x, T) => T[T.indexOf(x) + 1]?.t ?? '';
const slpRow = (x) => {
  const e = Object.keys(SLP)
    .filter((k) => k.length > 4 && x.row.startsWith(k.slice(0, 30)))
    .sort((a, b) => b.length - a.length)[0];
  return e ? SLP[e] : null;
};
const POS = tid('postureCompare'),
  SLS = tid('sleepSources'),
  HRC = tid('hrCompare'),
  RSC = tid('respCompare'),
  BIV = tid('beatIntervals');
const SUM = ['Mean SpO₂', 'Lowest SpO₂', 'Count of 4 % falls', 'Mask use', 'Residual AHI', 'Heart rate', 'rMSSD'];
const repDay = (T) => {
  const m = T.find((y) => /#nightReport.*header>p$/.test(y.at)).t.match(/^(\d+ \w+ \d{4}), (\d\d)/);
  return day(Date.parse(m[1] + ' ' + m[2] + ':00 UTC') - 432e5);
};
const NR = {
  'Mean SpO₂': 'OxyDex|stats.meanSpo2',
  'ODI-4': 'OxyDex|odi4.rate',
  'Residual AHI': 'CPAPDex|metrics.residualAHI',
  'Mask use': 'CPAPDex|metrics.usageHours',
  'Heart rate': 'ECGDex|hrv.time.hr',
  rMSSD: 'ECGDex|hrv.time.rmssd',
  'Lowest SpO₂': 'OxyDex|stats.minSpo2',
  'Time below 90 %': 'OxyDex|stats.t90pct',
  'Count of 4 % falls': 'OxyDex|odi4.count',
  SDNN: 'ECGDex|hrv.time.sdnn',
  'SDNN, ECG': 'ECGDex|hrv.time.sdnn',
  Obstructive: 'CPAPDex|metrics.obstructiveIndex',
  Central: 'CPAPDex|metrics.centralIndex',
  Hypopnea: 'CPAPDex|metrics.hypopneaIndex',
  'Pressure, median': 'CPAPDex|metrics.medianPressure',
  'Leak, 95th pct.': 'CPAPDex|metrics.p95Leak',
  'Large-leak time': 'CPAPDex|metrics.largeLeakPct',
  'Usable ECG': 'ECGDex|quality.analyzablePct',
  'Heart rate, wrist': 'PpgDex|hrv.time.hr',
  'rMSSD, wrist': 'PpgDex|hrv.time.rmssd',
  'Usable wrist': 'PpgDex|quality.analyzablePct',
  'Mask flow': 'CPAPDex|metrics.respRateMedian',
  ECG: 'ECGDex|hrv.frequency.respRate',
  Motion: 'MotionDex|motion.respRateBrpm'
};
const nr = (name, T) => (Object.hasOwn(NR, name) ? ['i:' + NR[name] + '|' + repDay(T)] : NO('night report ' + name));
const labs = (x, T) =>
  T.filter((y) => /#pairs.*pair-head$/.test(y.at) && T.indexOf(y) < T.indexOf(x))
    .slice(-2)
    .map((y) => y.t);
const pairLab = (x, T) => {
  const l = labs(x, T),
    n = x.before.match(/(\w+)$/)?.[1];
  const rows = T.filter((y) => y.at === x.at && T.indexOf(y) > T.indexOf(T.filter((q) => /#pairs.*pair-head$/.test(q.at) && T.indexOf(q) < T.indexOf(x)).at(-1)) && T.indexOf(y) <= T.indexOf(x));
  return l[rows.length - 1] ?? l.find((q) => q.startsWith(n)) ?? n;
};
const pairRow = (x, T) => {
  const last = (y) => tid('sleepSources').test(y.at) && +y.col === 3 && / and /.test(y.row) && y.row !== 'Ring motion and pulse';
  const mine = T.slice(T.indexOf(x)).find(last);
  return T.filter(last).indexOf(mine);
};
const posCol = (x) => ['', 'upright', 'lateral', 'prone', 'supine'][+x.col];
export const rules = [
  /* top of the page */
  { id: 'when', at: tid('ixWhen'), t: /^(.*\d.*)$/, to: j('#win') },
  { id: 'cover', at: tid('ixCover'), t: R('^#N recordings?$'), to: j('#nNodes') },
  { id: 'warn', at: /#warnBox/, t: /Node (\w+) built against kernel (\S+), expected (\w+) —/, g0: 2, to: (x, m, T, g) => ['j:' + (g === 2 ? '#mis|' + m[1] : 'kernelAudit.expected')] },
  { id: 'tl day', at: /#tlNote/, t: /The time line shows (\d{4}-\d\d-\d\d from \d\d:\d\d), the day with the most confirmed events/, none: PO },
  { id: 'warn lost', at: /#warnBox/, t: R('— #N events? carried no usable stamp'), none: PO },
  { id: 'warnload', at: /#warnBox/, t: /^.*$/, skip: 'message about a file that was read' },
  /* tiles */
  { id: 'back/other', at: /(ov-tv|kpi-val|fc-big)$/, t: R('^#N / #N$'), to: j('#body|supine|perHour', '#body|other|perHour') },
  { id: 'back/other none', at: /(ov-tv|kpi-val)$/, box: /^(On the back \/ other|Events per hour, back \/ other)/, t: /^(—)$/, to: j('#body|supine|perHour') },
  { id: 'nights tiles', at: /#ixCards-nights/, t: R('#N', ''), none: NIGHTS },
  { id: 'nights tiles rest', at: /#ixCards-nights/, t: /^.*$/, skip: 'text beside a day summary' },
  { id: 'gap files', at: /#ixCards-time.*ov-tv$/, box: /^Files that name their gaps/, none: PO },
  { id: 'position spread', at: /#ixCards-agree.*ov-tv$/, box: /^Position/, t: /^(.*)$/, none: PO },
  { id: 'tile', at: /(ov-tv|kpi-val)$/, t: R('^#N%?$'), to: (x) => tile(x) },
  { id: 'events in h', at: /ov-ts$/, box: /^Confirmed breathing/, t: R('^#N events? in #N h'), to: j('#nConf', '#ovh') },
  { id: 'h overlap', at: /kpi-sub$/, t: R('^#N h overlap'), to: j('#ovh') },
  { id: 'paired', at: /kpi-sub$/, t: R('^#N/#N desats'), to: j('#nConf', '#dips') },
  { id: 'of h', at: /kpi-sub$/, t: R('^#N of #N h'), to: j('#ovh', '#ovh') },
  { id: 'of dips', at: /ov-ts$/, t: R('^#N of #N dips'), to: j('#nConf', '#dips') },
  { id: 'of oxygen dips', at: /ov-ts$/, t: R('^of #N oxygen dips'), to: j('#dips') },
  { id: 'of surges', at: /ov-ts$/, t: R('^of #N surges'), to: j('#surges') },
  { id: 'chance found', at: /ov-ts$/, t: R('events in the night, #N found'), to: j('#nConf') },
  { id: 'rate events', at: /ov-ts$/, box: /^Rate /, t: R('^#N events? in #N h'), to: (x, m, T, g) => ['j:#body|' + (/back/.test(first(x)) ? 'supine' : 'other') + '|' + ['events', 'hours'][g - 1]] },
  { id: 'ratio range', at: /ov-ts$/, t: R('95 % range #N to #N'), to: j('positional.rateRatioLo', 'positional.rateRatioHi') },
  { id: 'why undecided', at: /(kpi-sub|ov-ts|fc-note)$/, t: R('\\(#N on the back and #N on the side or the front\\)'), to: j('#body|supine|events', '#body|other|events') },
  { id: 'ahi sub', at: /(kpi-sub|ov-ts)$/, t: R('confirmed #N/h, #N central'), to: j('deviceScoredAHI.confirmedIndex', 'deviceScoredAHI.residualGap') },
  { id: 'pap nights', at: /(kpi-sub|ov-ts|fc-note)$/, t: R('#N (?:CPAP|PAP) nights (?:overlap|share)'), to: j('#npn') },
  { id: 'pap night', at: /(kpi-sub|ov-ts|fc-note)$/, t: PN, to: pn },
  { id: 'too few', at: /(kpi-sub|fc-unit)$/, t: R('too few nights: #N of 3'), none: PO },
  { id: 'too few tile', at: /ov-ts$/, t: R('^#N nights? has both|^#N nights? have both'), none: PO },
  { id: 'n nights', at: /(kpi-sub|ov-ts)$/, t: R('(?:r · |correlation over )#N nights'), to: j('#gn') },
  { id: 'middle of', at: /ov-tl$/, t: R('middle of #N sources'), to: (x) => ['j:#hrvN|' + (/^rMSSD/.test(x.t) ? 'rmssd' : 'sdnn')] },
  { id: 'middle of br', at: /ov-ts$/, box: /^Breathing rate/, t: R('^middle of #N sources'), to: j('respiration.n') },
  { id: 'middle one of', at: /ov-ts$/, t: R('middle one of #N sources'), to: (x) => ['j:#hrvN|' + (/^rMSSD/.test(first(x)) ? 'rmssd' : 'sdnn')] },
  {
    id: 'windows same',
    at: /ov-ts$/,
    t: R('^same answer in #N of #N windows'),
    to: (x, m, T, g) => {
      const b = tile(x)[0];
      return [b.replace(/agreePct$/, g === 1 ? 'same' : 'n')];
    }
  },
  { id: 'shared windows', at: /ov-ts$/, t: R('^mean over the #N shared'), to: (x) => hp(x, 'n') },
  { id: 'limits hr', at: /ov-ts$/, t: R('95 % of windows: #N to #N'), to: (x, m, T, g) => hp(x, ['loaLowBpm', 'loaHighBpm'][g - 1]) },
  { id: 'limit br', at: /ov-ts$/, t: R('limit for the same answer: #N'), to: j('respiration.agreeThresholdBrpm') },
  { id: 'stretches', at: /ov-ts$/, t: R('^in #N stretch'), to: j('window.intersectionSegments') },
  { id: 'of pairs', at: /ov-ts$/, t: R('^of #N pairs?'), to: j('#pairsAll') },
  { id: 'tested', at: /ov-ts$/, t: R('^#N pairs? tested with events, #N with heart'), to: j('#nSkew', '#nRate') },
  { id: 'of files', at: /ov-ts$/, t: R('^of #N, (?:so|the)'), to: j('#nNodes') },
  /* this night */
  { id: 'tag', at: /#inTagb$/, skip: 'place of the line on the time line' },
  { id: 'v-h', at: tid('inv-h'), t: R('^#N$'), to: (x, m, T) => ['j:#at|hr|' + T.find((y) => /#inTagb$/.test(y.at)).t] },
  { id: 'v-r', at: tid('inv-r'), t: R('^#N$'), to: (x, m, T) => ['j:#at|br|' + T.find((y) => /#inTagb$/.test(y.at)).t] },
  { id: 'near win', at: tid('nearNote'), t: R('#N s before to #N s after'), to: j('matchWindow.leadMaxSec', 'matchWindow.trailMaxSec') },
  { id: 'e start', at: /#eTb$/, t: /^(.+)$/, to: (x, m) => ['j:#near|' + m[1] + '|t'] },
  ...[
    ['eLb', 'durSec', ' s'],
    ['eDb', 'meta.desatDepth', ' %'],
    ['eAb', 'meta.latencySec', ' s'],
    ['eCb', 'conf', '']
  ].map(([id, k, u]) => ({ id, at: new RegExp('#' + id + '$'), t: R('^#N(?:' + u + ')?$'), to: (x, m, T) => ['j:#near|' + eT(T) + '|' + k] })),
  { id: 'e pos', at: /#ePb$/, t: /^(—)$/, to: (x, m, T) => ['j:#near|' + eT(T) + '|meta.position'] },
  { id: 'per hour', at: /#perh.*\.v$/, t: R('^#N$'), to: (x, m, T) => ['j:#hour|' + nextT(x, T).slice(0, 2)] },
  { id: 'hr bar', at: /#hr0.*\.v$/, t: R('^#N bpm'), to: (x, m, T) => ['j:heartRate.sources.' + ord(x, T) + '.bpm'] },
  ...[
    ['rm', 'rmssd'],
    ['sd', 'sdnn']
  ].flatMap(([id, k]) => [
    { id: id + ' bar', at: new RegExp('#' + id + '\\..*\\.v$'), t: R('^#N ms'), to: (x, m, T) => ['j:hrvConsensus.blocks.0.' + k + '.values.' + ord(x, T) + '.v'] },
    { id: id + ' note', at: tid(id + 'Note'), t: R('middle value, #N ms'), to: j('#hrvK|' + k + '|median') }
  ]),
  { id: 'sum n', at: /#ixSum/, t: R('^#N recordings?'), to: j('#nNodes') },
  { id: 'sum two', at: /#ixSum/, t: R('share #N minutes'), to: (x) => ['j:window.' + (/All of them/.test(x.t) ? 'intersectionMin' : 'overlapMin')] },
  { id: 'sum ev', at: /#ixSum/, t: R('^#N oxygen dips? ha\\w+ an answer of the heart: #N each hour'), to: j('#nConf', 'confirmedApneaIndex') },
  { id: 'sum chance', at: /#ixSum/, t: R('Chance alone gives #N event'), to: j('apneaNullModel.expectedConfirmed') },
  { id: 'sum pos', at: /#ixSum/, t: R('rate is #N each hour on the back and #N in other'), to: j('#body|supine|perHour', '#body|other|perHour') },
  {
    id: 'sum hr',
    at: /#ixSum/,
    t: R('Over the #N shared 5-minute windows, the mean heart rates of (Chest ECG|Optical|PAP device) and (Chest ECG|Optical|PAP device) differ by #N bpm'),
    to: (x, m, T, g) => (g === 2 || g === 3 ? ['j:#nn|' + m[g]] : ['j:#hpair|' + NODE[m[2]] + '|' + NODE[m[3]] + '|' + (g === 1 ? 'n' : 'abs')])
  },
  { id: 'sum hrv', at: /#ixSum/, t: R('highest and the lowest rMSSD differ by #N %'), to: j('#hrvK|rmssd|divergencePct') },
  { id: 'sum glu', at: /#ixSum/, t: R('Over #N nights the correlation is #N\\.'), to: (x, m, T, g) => (g === 1 ? ['j:#gn'] : ['j:#corr']) },
  { id: 'sum glu few', at: /#ixSum/, t: R('#N nights? has both values'), none: PO },
  { id: 'of three', at: /(kpi-sub|fc-unit|ov-ts|row>b|fc-note|tl-foot)$/, t: /of 3$|needs? 3\b|^95 % range/, skip: LIMIT },
  { id: 'sum fixed', at: /#ixSum/, t: /needs 3|in each 5|needs two or more|5-minute/, skip: LIMIT },
  { id: 'load two', at: /iv-sub$/, t: /^Load 2 or more/, skip: LIMIT },
  /* events */
  { id: 'depth ev', at: /#depth.*title$/, t: SEC, to: (x, m, T) => ['j:#fclock|' + mark(x, T, 'depth', SEC)] },
  { id: 'conf ev', at: /#conf.*title$/, t: SEC, to: (x, m, T) => ['j:#cclock|' + mark(x, T, 'conf', SEC)] },
  { id: 'depth pos', at: /#depth.*title$/, t: LIE, to: (x, m, T, g) => ['j:#pos|' + mark(x, T, 'depth', LIE) + '|' + ['t', 'cls'][g - 1]] },
  { id: 'dd', at: /#dd.*\.v$/, t: R('^#N$'), to: (x, m, T) => ['j:#depth|' + parseInt(nextT(x, T))] },
  { id: 'rate bar', at: /#rate.*\.v$/, t: R('^#N$'), to: (x, m, T) => ['j:#body|' + ['supine', 'other'][ord(x, T)] + '|perHour'] },
  { id: 'hours bar', at: /#hours.*\.v$/, t: R('^#N$'), to: (x, m, T) => (ord(x, T) < 2 ? ['j:#body|' + ['supine', 'other'][ord(x, T)] + '|hours'] : ['j:#body|upright|hours']) },
  { id: 'ratio bar', at: /#ratio.*\.v$/, t: R('^×#N$'), to: j('positional.rateRatio') },
  {
    id: 'find time',
    at: /#findTable.*tbody.*mono$/,
    when: (x) => +x.col === 0,
    t: /^(.+)$/,
    to: (x, m, T) => {
      const i = ord(x, T, (y) => +y.col === 0);
      return ['j:#f|' + i + '|time', 'c:' + i + '|Wall clock'];
    }
  },
  {
    id: 'find conf',
    at: /#findTable.*tbody.*mono$/,
    t: R('^#N$'),
    when: (x) => +x.col === 2,
    to: (x, m, T) => {
      const i = ord(x, T, (y) => +y.col === 2);
      return ['j:#f|' + i + '|conf', 'c:' + i + '|Confidence'];
    }
  },
  {
    id: 'find note',
    at: /#findTable.*tbl-note$/,
    t: /^(.*\d.*)$/,
    to: (x, m, T) => {
      const i = T.filter((y) => /#findTable.*mono$/.test(y.at) && +y.col === 0 && T.indexOf(y) < T.indexOf(x)).length - 1;
      return ['j:#note|' + i, 'c:' + i + '|Evidence'];
    }
  },
  { id: 'find n', at: tid('findCount'), t: R('^#N findings?'), to: j('#nFind') },
  { id: 'find all', at: tid('findAll'), skip: 'button' },
  { id: 'card conf', at: /#findings.*fc-big$/, box: /^Confirmed apnea events/, t: R('^#N$'), to: j('#nConf') },
  { id: 'card conf u', at: /#findings.*fc-unit$/, t: R('events · index #N/h'), to: j('confirmedApneaIndex') },
  {
    id: 'card matched',
    at: /#findings.*fc-note$/,
    t: R('Matched #N/#N desaturations and #N/#N surges\\. Unmatched desats \\(#N\\).*unmatched surges \\(#N\\)'),
    to: j('#nConf', '#dips', '#nConf', '#surges', '#unD', '#unS')
  },
  { id: 'card window', at: /(#findings.*fc-note)$/, t: /surge −(\d+)s…\+(\d+)s vs/, to: j('matchWindow.leadMaxSec', 'matchWindow.trailMaxSec') },
  { id: 'card no pos', at: /#findings.*fc-note$/, t: R('no position #N events? in #N h'), to: j('positional.eventsNoPosition', 'positional.hoursNoPosition') },
  {
    id: 'card ratio',
    at: /#findings.*fc-note$/,
    t: R('ratio #N, 95 % range #N to #N(?: \\(spread of the events #N\\))?'),
    to: j('positional.rateRatio', 'positional.rateRatioLo', 'positional.rateRatioHi', 'positional.eventSpread')
  },
  { id: 'card share', at: /#findings.*fc-note$/, t: R('Share of the events that are supine: #N ?%'), to: j('positional.supineRate*100') },
  { id: 'card pos', at: /#findings.*fc-big$/, box: /^Positional/, t: /^(—)$/, to: j('#body|supine|perHour') },
  {
    id: 'card body',
    at: /#findings.*fc-note$/,
    t: R('(back|side or front|side or the front|upright|no position|on the back|on the side or the front) #N events? in #N h'),
    g0: 2,
    to: (x, m, T, g) => [
      'j:' +
        (/^no/.test(m[1])
          ? 'positional.' + (g === 2 ? 'events' : 'hours') + 'NoPosition'
          : '#body|' + (/^(on the )?back/.test(m[1]) ? 'supine' : /upright/.test(m[1]) ? 'upright' : 'other') + '|' + (g === 2 ? 'events' : 'hours'))
    ]
  },
  { id: 'card sw', at: /#findings.*fc-big$/, t: /^(\d\d:\d\d)$/, to: (x, m) => ['j:#swt'] },
  {
    id: 'card note',
    at: /#findings.*fc-note$/,
    t: /^((?:Sleep and wake|Periodic breathing) .*\d.*)$/,
    to: (x) => ['j:#tnote|' + (/^Sleep/.test(x.t) ? 'sleep_wake_unreconciled' : 'periodic_breathing')]
  },
  { id: 'card ahi', at: /#findings.*fc-big$/, box: /^Device/, t: R('^#N$'), to: j('deviceScoredAHI.ahi') },
  { id: 'card ahi u', at: /#findings.*fc-unit$/, t: R('CPAPDex · #N h'), to: j('deviceScoredAHI.therapyHours') },
  {
    id: 'card ahi n',
    at: /#findings.*fc-note$/,
    t: R('central #N · obstructive #N · hypopnea #N/h'),
    to: j('deviceScoredAHI.components.central', 'deviceScoredAHI.components.obstructive', 'deviceScoredAHI.components.hypopnea')
  },
  { id: 'card ahi c', at: /#findings.*fc-note$/, t: R('confirmed index \\(#N/h.*device AHI by #N/h'), to: j('deviceScoredAHI.confirmedIndex', 'deviceScoredAHI.residualGap') },
  { id: 'pap nights 2', at: /fc-note$/, t: R('#N CPAP nights share'), to: j('#npn') },
  { id: 'card pb', at: /#findings.*fc-big$/, box: /^Periodic/, t: R('^#N'), to: j('#pb|n') },
  /* agreement */
  { id: 'same', at: /#same.*row>b$/, t: R('^#N %$'), to: (x, m, T) => ['j:#sameN|' + ord(x, T)] },
  { id: 'chr', at: /#chr.*row>b$/, t: R('^#N %$'), to: (x, m, T) => ['j:heartRate.series.' + ord(x, T) + '.n', 'j:#share|hr|' + ord(x, T)].slice(1) },
  { id: 'crs', at: /#crs.*row>b$/, t: R('^#N %$'), to: (x, m, T) => ['j:#share|br|' + ord(x, T)] },
  { id: 'hr row name', at: HRC, t: /^\w+, start (\d{4}-\d\d-\d\d \d\d:\d\d)$/, none: PO },
  { id: 'hr later', at: HRC, when: (x) => isMore(x), t: /^(—)$/, none: PO },
  { id: 'hr pair b', at: HRC, row: / − /, when: (x) => +x.col === 1, t: R('^#N$'), to: (x) => ['j:#hpair|' + x.row.replace(' − ', '|') + '|biasBpm'] },
  { id: 'hr pair l', at: HRC, row: / − /, when: (x) => +x.col === 2, t: R('^#N to #N$'), to: (x, m, T, g) => ['j:#hpair|' + x.row.replace(' − ', '|') + '|' + ['loaLowBpm', 'loaHighBpm'][g - 1]] },
  { id: 'hr pair n', at: HRC, row: / − /, when: (x) => +x.col === 3, t: R('^#N$'), to: (x) => ['j:#hpair|' + x.row.replace(' − ', '|') + '|n'] },
  { id: 'hr src', at: HRC, when: (x) => +x.col === 1, t: R('^#N$'), to: (x) => ['j:#src|heartRate|' + cellNode(x) + '|bpm'] },
  { id: 'hr cov', at: HRC, when: (x) => +x.col === 2, t: R('^#N of #N windows · #N min'), to: (x, m, T, g) => ser('heartRate', ['n', 'of', 'coveredMin'][g - 1])(x) },
  { id: 'hr cov none', at: HRC, when: (x) => +x.col === 2, t: /^(—)$/, to: ser('heartRate', 'n') },
  { id: 'hr shift', at: HRC, t: R('largest shift in a pair is #N s'), to: j('#shift') },
  { id: 'br src', at: RSC, when: (x) => +x.col === 1, t: R('^#N$'), to: (x) => ['j:#src|respiration|' + cellNode(x) + '|brpm'] },
  { id: 'br cov', at: RSC, when: (x) => +x.col === 2, t: R('^#N of #N windows · #N min'), to: (x, m, T, g) => ser('resp', ['n', 'of', 'coveredMin'][g - 1])(x) },
  { id: 'br cov none', at: RSC, when: (x) => +x.col === 2, t: /^(—)$/, to: ser('resp', 'n') },
  { id: 'br bias', at: RSC, when: (x) => +x.col === 3, t: R('^#N \\(#N to #N\\)$'), to: (x, m, T, g) => ['j:#rpair|' + cellNode(x) + '|' + ['biasBrpm', 'loaLowBrpm', 'loaHighBrpm'][g - 1]] },
  { id: 'br n', at: RSC, when: (x) => [3, 4].includes(+x.col), t: R('^#N$'), to: (x) => ['j:#rpair|' + cellNode(x) + '|' + (+x.col === 3 ? 'biasBrpm' : 'n')] },
  {
    id: 'slp pair',
    at: SLS,
    row: / and .* (and|stage|motion)|^\w+ \w+ (network|vote|motion.*) and /,
    t: R('^#N(?: %)?(?: \\(few windows\\))?$'),
    to: (x, m, T) => ['j:#slprow|' + pairRow(x, T) + '|' + ['', 'agreePct', 'kappa', 'n'][+x.col]]
  },
  { id: 'slp share', at: SLS, t: R('^#N %$'), to: (x) => ['j:#ss|sleepSources|' + slpRow(x) + '|' + ['', 'wake', 'sleep'][+x.col]] },
  { id: 'slp of', at: SLS, t: R('^#N of #N$'), to: (x, m, T, g) => ['j:#ss|sleepSources|' + slpRow(x) + '|' + ['scored', 'windows'][g - 1]] },
  { id: 'slp note', at: SLS, t: R('same answer in #N % of the #N windows'), to: j('#tog|pct', '#tog|n') },
  { id: 'pos share', at: POS, t: R('^#N %$'), to: (x) => ['j:#ss|posture|' + slpRow(x) + '|' + posCol(x)] },
  { id: 'pos of', at: POS, t: R('^#N of #N$'), to: (x, m, T, g) => ['j:#ss|posture|' + slpRow(x) + '|' + ['scored', 'windows'][g - 1]] },
  ...[
    ['Typical', 'medianAbsMs', ' ms'],
    ['Signed', 'medianDiffMs', ' ms'],
    ['Worst', 'worstAbsMs', ' ms'],
    ['Mean interval', 'night.dMeanPct', ' %'],
    ['rMSSD', 'night.dRmssdPct', ' %'],
    ['SDNN', 'night.dSdnnPct', ' %'],
    ['The same fit against other', 'wrongAbsMs', ' ms']
  ].map(([r, k, u]) => ({ id: 'bi ' + r, at: BIV, row: new RegExp('^' + r, 'i'), t: R('^#N' + u + '$'), to: j('#bi|' + k) })),
  { id: 'bi n', at: BIV, row: /^Intervals/, t: R('^#N and #N$'), to: j('#bi|night.nSelf', '#bi|night.nFirmware') },
  { id: 'bi win', at: BIV, row: /^Windows compared/, t: R('^#N of #N$'), to: j('#bi|scored', '#bi|windows') },
  { id: 'bi none', at: BIV, t: R('^Windows with no value: #N ×'), to: j('#bw') },
  { id: 'bi wrong', at: BIV, t: R('5 minutes away gives #N ms'), to: j('#bi|wrongAbsMs') },
  { id: 'bi sample', at: BIV, t: R('ECG sample lasts #N ms'), to: j('#bi|night.sampleMs') },
  { id: 'cons head', at: /#movedAgree.*h4$/, t: /^HRV consensus · (.+)$/, to: j('hrvConsensus.blocks.0.window') },
  { id: 'cons big', at: /#movedAgree.*fc-big$/, t: R('^#N%?$'), to: j('hrvConsensus.blocks.0.divergencePct') },
  { id: 'cons note', at: /#movedAgree.*fc-note$/, t: R('(?:divergence|within) #N%'), to: j('hrvConsensus.blocks.0.divergencePct') },
  { id: 'cons per', at: /#movedAgree.*fc-note$/, t: R('RMSSD #N%, SDNN #N%'), to: j('#hrvK|rmssd|divergencePct', '#hrvK|sdnn|divergencePct') },
  { id: 'pb head', at: /#findings.*h4$/, t: /^Periodic breathing · (.+)$/, to: j('periodicBreathing.blocks.0.window') },
  /* nights */
  { id: 'glu corr', at: /#glu.*row>b$/, before: 'Correlation (r)', t: R('^#N$'), to: j('#corr') },
  { id: 'glu few', at: /#glu.*row>b$/, before: 'Correlation (r)', t: R('^— #N nights?'), none: PO },
  { id: 'glu n', at: /#glu.*row>b$/, before: 'Nights with both values', t: R('^#N$'), to: j('#gn') },
  { id: 'glu', at: /#glu.*row>b$/, t: R('^#N$'), none: PO },
  { id: 'moved r', at: /#movedNights.*fc-big$/, t: R('^#N$'), to: j('#corr') },
  { id: 'moved both', at: /#movedNights.*fc-note$/, t: R('#N nights had both'), to: j('#gn') },
  { id: 'moved over', at: /#movedNights.*fc-note$/, t: R('over #N overlapping nights'), to: j('#gn') },
  { id: 'moved n', at: /#movedNights.*fc-note$/, t: R('#N (?:nights? has both|nights? have both|overlapping|nights? had both|carried|a glucose CV)|coverage #N%'), none: PO },
  { id: 'moved wear', at: /#movedNights/, t: /30-day wear|needs? 3/, skip: LIMIT },
  {
    id: 'long',
    at: /#(longBody|longStoreBar|heat|heatNote|covNote|t1Note|movedNights)|section-block/,
    t: R('#N'),
    when: (x) => /(cor-|ltc-|long-|\.v$|>b$|Note|cg-date)/.test(x.at) && !/^\s*$/.test(x.t),
    none: NIGHTS
  },
  /* time */
  { id: 'clk lag', at: /#clk.*row>b$/, t: R('^#N s$'), to: (x, m, T) => ['j:#clk|' + Math.floor(ord(x, T) / 2) + '|lagSec'] },
  { id: 'clk hits', at: /#clk.*row>b$/, t: R('^#N of #N$'), to: (x, m, T, g) => ['j:#clk|' + Math.floor(ord(x, T) / 2) + '|' + ['hits', 'nA'][g - 1]] },
  { id: 'cannot mark', at: /#cannot/, t: R('other or not stated in #N file'), to: j('#nMis') },
  { id: 'cannot gap', at: /#cannot/, t: R('not stated by #N file'), none: PO },
  { id: 'mat', at: /#mat.*\.v$/, t: R('^#N$'), to: (x, m, T) => ['j:#mat|' + ord(x, T)] },
  { id: 'mat many', at: /#mat/, t: R('^#N recordings are'), to: j('#nNodes') },
  /* files */
  {
    id: 'hero',
    at: /#hero.*hero-h1$/,
    t: R('^#N min of overlap across #N recordings(?: · #N min all-node)?(?: over #N stretches)?'),
    to: j('window.overlapMin', '#nNodes', 'window.intersectionMin', 'window.intersectionSegments')
  },
  { id: 'hero win', at: /#hero.*hero-sub$/, t: /(\w+) \((\w{3} \d+, \d\d:\d\d–\d\d:\d\d)\)/, g0: 2, to: (x, m) => ['j:#hero|' + m[1] + '|' + m[2]] },
  { id: 'pair head', at: /#pairs.*pair-head$/, t: /^(\w+ · \w{3} \d+)$/, to: (x, m) => ['j:#lab|' + m[1]] },
  { id: 'pair win', at: /#pairs.*pair-rows>div>.mono$/, t: /^(\w{3} \d+ \d\d:\d\d–.*\d\d:\d\d)$/, to: (x, m, T) => ['j:#wtxt|' + pairLab(x, T)] },
  { id: 'pair ov', at: /#pairs.*pair-ov>.mono$/, t: R('^(?:#N min|(—|none))$'), to: (x, m, T) => ['j:#pov|' + labs(x, T).join('|')] },
  { id: 'tol', at: tid('tolVal'), t: R('^#Ns$'), to: j('matchWindow.unionPrefilterSec') },
  {
    id: 'chip',
    at: /#chips.*chip-meta$/,
    t: R('^(\\d{4}-\\d\\d-\\d\\d) · (.*\\d\\d:\\d\\d–.*\\d\\d:\\d\\d) · #N events?'),
    to: (x, m, T, g) => [
      'j:#chip|' + x.before.match(/\w+/)[0] + '|' + ord(x, T, (y) => y.before.match(/\w+/)?.[0] === x.before.match(/\w+/)[0] && /^\d/.test(y.t)) + '|' + ['date', 'span', 'nEvents'][g - 1]
    ]
  },
  { id: 'chip none', at: /#chips.*chip-meta$/, t: R('^(—) · date unknown · #N events?'), to: (x, m, T, g) => ['j:#undated|' + ['date', 'nEvents'][g - 1]] },
  { id: 'chip lost', at: /#chips.*chip-warn$/, t: R('#N unstamped'), none: PO },
  { id: 'undated', at: /tl-undated$/, t: R('^#N node'), to: j('#nUndated') },
  {
    id: 'lane',
    at: /tl-lane-date$/,
    t: /^(\d{4}-\d\d-\d\d.*)$/,
    to: (x, m, T) => ['j:#lane|' + x.before.match(/\w+$/)?.[0] + '|' + ord(x, T, (y) => y.before.match(/\w+$/)?.[0] === x.before.match(/\w+$/)?.[0])]
  },
  /* night report */
  { id: 'nr head', at: /#nightReport.*header>p$/, t: /^(\d+ \w+ \d{4}), (\d\d:\d\d) to (\d\d:\d\d) next day/, to: (x, m, T, g) => ['j:#rep|' + repDay(T) + '|' + ['date', 'from', 'to'][g - 1]] },
  { id: 'nr other', at: /#nightReport.*nr-abs/, t: /(\d{4}-\d\d-\d\d \d\d:\d\d)/, to: (x, m) => ['j:#start|' + m[1]] },
  { id: 'nr card', at: /#nightReport.*nr-big>b$/, t: R('^#N$'), to: (x, m, T) => nr(first(x), T) },
  { id: 'nr sum', at: /#nightReport.*nr-q>b$/, t: R('^#N$'), to: (x, m, T) => nr(SUM[ord(x, T)], T) },
  { id: 'nr row', at: /nr-dense.*td>b$/, t: R('^#N$'), to: (x, m, T) => nr(x.row, T) },
  { id: 'nr fixed', at: /#nightReport|nr-dense/, t: /ODI-4|4 % or more|below 90 %|of 4 % falls|95th pct|30 s counts|of the 5-minute windows/, skip: NAME },
  /* no result */
  { id: 'hero ver', at: /logo-sub|\.dxl|sidebar-data-info/, skip: LIC },
  { id: 'link', at: tid('ixNotesLink'), t: R('^#N notes?'), none: PO },
  { id: 'sel', at: tid('nightSel'), t: /^(\d{4}-\d\d-\d\d \d\d:\d\d)/, to: (x, m) => ['j:#start|' + m[1]] },
  { id: 'gen', at: /#genDays|dropZone/, skip: SET },
  { id: 'zoom', at: /tl-zoom-val|tl-tools/, skip: SET },
  { id: 'axis', at: SVGAX, skip: AX },
  { id: 'axis2', at: /(tl-axis-lbl|nr-ax|\.nr-ls)$/, skip: AX },
  { id: 'keys', at: /Key\.keys>span$|cor-pair>b$|ltc-metric$/, skip: NAME },
  { id: 'head', at: /(thead.*th|h4|dz-title|tbody>tr>td|tl-foot|fc-note|long-empty|tbl-note|warn-row|ix-none|ov-tl)$/, skip: LIMIT },
  { id: 'first row', at: /tbody>tr>th$/, skip: NAME },
  { id: 'odi name', at: /ov-ts$/, t: /ODI-4|95 % of windows|5-minute|goes? from|needs 3|needs? \d|_RR/, skip: NAME },
  { id: 'range words', at: /ov-ts$|kpi-sub$/, t: /from −1 to \+1/, skip: LIMIT }
];
export const refusedRules = [],
  reviewRules = [],
  pairs = () => [],
  reviewPairs = () => [];
export const META = /(^|\.)(schema|kernel|generated|clockSkew\.fits)(\.|$)|(tMs|Ms|cellSec|pairMin|\.k)$/;
export const EXPORTS = { json: 'JSON', csv: 'CSV' };
export const reviewExports = exportsOf;
