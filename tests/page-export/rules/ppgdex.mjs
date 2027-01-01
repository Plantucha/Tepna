// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The table of names of PpgDex: which export field holds each number of the page. Page of origin/main a80104f204.
import { csvRows, dig } from '../compare.mjs';
const N = '([-−+]?\\d[\\d,]*(?:\\.\\d+)?|[—–])';
const R = (s, f = '') => new RegExp(s.replaceAll('#N', N), f);
const MON = 'January February March April May June July August September October November December'.split(' '),
  iso = (ms) => new Date(ms).toISOString();
const sec = (s) => s.split(':').reduce((a, v) => a * 60 + +v, 0),
  DAY = 864e5;

/** One value: its name on the page → its fields in the JSON. `also` is a second field of the JSON with the same name. */
export const FIELD = {
  Duration: ['recording.durationMin'],
  'Sample rate': ['recording.sampleRateHz', 'recording.timing.rate'],
  'Pulses detected': ['recording.beats'],
  'Mean interval': ['hrv.time.meanRR'],
  'Pulse rate': ['hrv.time.hr'],
  SDNN: ['hrv.time.sdnnRobust', 'hrv.time.sdnn'],
  rMSSD: ['hrv.time.rmssd'],
  pNN50: ['hrv.time.pnn50'],
  'ln rMSSD': ['hrv.time.lnRMSSD'],
  'Triangular index': ['hrv.time.triIdx'],
  SD1: ['hrv.poincare.sd1'],
  SD2: ['hrv.poincare.sd2'],
  'SD1/SD2': ['hrv.poincare.sd1sd2'],
  'Ellipse area': ['hrv.poincare.ellipseArea'],
  VLF: ['hrv.frequency.vlf'],
  LF: ['hrv.frequency.lf'],
  HF: ['hrv.frequency.hf'],
  'LF/HF': ['hrv.frequency.lfhf'],
  'LF n.u.': ['hrv.frequency.lfnu'],
  'HF n.u.': ['hrv.frequency.hfnu'],
  'Total power': ['hrv.frequency.totalPower'],
  'Amplitude LF': ['pulseAmplitudeVariability.lfPct'],
  'Amplitude HF': ['pulseAmplitudeVariability.hfPct'],
  'Amplitude LF/HF': ['pulseAmplitudeVariability.lfhf'],
  'DFA α1': ['hrv.nonlinear.dfaAlpha1'],
  SampEn: ['hrv.nonlinear.sampEn'],
  'Rise time': ['morphology.riseTimeMs'],
  'Pulse width': ['morphology.pulseWidthMs'],
  'Notch time': ['morphology.notchTimeMs'],
  'Augmentation index': ['morphology.augmentationIndexPct'],
  'Reflection index': ['morphology.reflectionIndex'],
  'SDPPG b/a': ['morphology.sdppgBA'],
  'Aging index': ['morphology.sdppgAGI'],
  'Perfusion index': ['morphology.perfusionIndexPct'],
  'Usable signal': ['quality.analyzablePct'],
  'Clean pulses': ['quality.cleanBeatPct'],
  'Mean signal score': ['quality.meanSQI'],
  'Intervals corrected': ['quality.correctionRatePct'],
  'Strong movement': ['quality.motionRejectedPct', 'motion.motionRejectedPct'],
  'Mean movement index': ['motion.meanMotionIndex'],
  'Light sensors agree': ['quality.ledAgreementPct'],
  'Rest HR': ['personalization.restingHR'],
  'SDNN, whole record': ['hrv.time.sdnn'],
  'VO₂max estimate': ['personalization.vo2maxEst'],
  'Mean interval, app and device': ['quality.deviceAgreementPct', 'validation.deviceAgreementPct']
};
/** Column of the CSV → field of one 5-min window in the JSON. */
const COL = {
  epoch_min: 'tMin',
  beats: 'beats',
  hr_bpm: 'hr',
  meanRR_ms: 'meanRR',
  rmssd_ms: 'rmssd',
  sdnn_ms: 'sdnn',
  pnn50_pct: 'pnn50',
  lf: 'lf',
  hf: 'hf',
  lfhf: 'lfhf',
  pi_pct: 'pi',
  motionIndex: 'motionIndex'
};

let CUR = null; // the exports of the state in work
export function exportsOf(files) {
  const W = JSON.parse(files.json),
    also = new Set(),
    use = (p) => also.add('j:' + p),
    C = files.csv ? csvRows(files.csv) : null,
    L = W.sessions || [W];
  /* With two recordings or more the JSON is a list. The page shows the one whose 5-min windows are in the CSV. */
  const same = (s) => C && s.timeseries.epochs.length === C.length - 1 && s.timeseries.epochs.every((e, i) => [1, 3, 4].every((c) => String(e[COL[C[0][c]]] ?? '') === C[i + 1][c]));
  const hit = L.length === 1 || !C ? [L[0]] : L.filter(same);
  if (hit.length !== 1) throw Error(hit.length + ' recordings of the JSON have the windows of the CSV');
  const raw = W.sessions ? { ...hit[0], crossNight: W.crossNight, sessionCount: W.sessionCount } : hit[0],
    rec = raw.recording,
    t0 = rec.startEpochMs,
    ep = raw.timeseries.epochs;
  /* The time of the day of a text, on the day of the recording. A text with no clock time gives the time from the start. */
  const base = t0 ?? 0,
    inst = (s) => {
      const d0 = Math.floor(base / DAY) * DAY;
      let t = (t0 == null ? 0 : d0) + sec(s) * 1000;
      if (t0 != null && t < base - 1000) t += DAY;
      return t;
    };
  const eT = (e) => (t0 == null ? (e.tMin ?? NaN) * 6e4 : e.tMs),
    win = (s) => ep.findIndex((e) => eT(e) <= inst(s) && inst(s) < eT(e) + 3e5);
  const sp = {
    nth: () => L.indexOf(hit[0]) + 1,
    recMin: () => {
      use('recording.durationSec');
      return rec.durationSec / 60;
    },
    cutMin: () => {
      use('recording.edgeSettle.startFloorSec');
      return rec.edgeSettle.startFloorSec / 60;
    },
    leftMin: () => rec.durationSec / 60 - rec.durationMin,
    sensor: () => {
      use('recording.channel');
      return rec.channel == null ? null : rec.channel + 1;
    },
    start: () => (t0 == null ? null : iso(t0).slice(0, 16).replace('T', ' ')),
    date: () => (t0 == null ? null : `${new Date(t0).getUTCDate()} ${MON[new Date(t0).getUTCMonth()]} ${new Date(t0).getUTCFullYear()}`),
    from: () => (t0 == null ? null : iso(t0).slice(11, 16)),
    till: () => (t0 == null ? null : iso(Math.round((rec.computeEndMs + (rec.edgeSettle?.applied ? rec.edgeSettle.endFloorSec * 1000 : 0)) / 1000) * 1000).slice(11, 16)),
    gapMin: () => {
      use('hrv.frequency.maxBeatGapSec');
      return raw.hrv.frequency.maxBeatGapSec == null ? null : raw.hrv.frequency.maxBeatGapSec / 60;
    },
    acSec: () => {
      use('morphology.perfusionIndexCoveredAc');
      return raw.morphology.perfusionIndexCoveredAc / rec.sampleRateHz;
    },
    spanSec: () => {
      use('morphology.perfusionIndexSpan');
      return raw.morphology.perfusionIndexSpan / rec.sampleRateHz;
    },
    band: (k) => {
      const f = raw.hrv.frequency;
      return f[k] == null ? null : (100 * f[k]) / (f.vlf + f.lf + f.hf);
    },
    at: (s, f) => {
      const i = win(s);
      if (i < 0) return null;
      use('timeseries.epochs.*.' + f);
      return ep[i][f];
    },
    inWin: (s) => {
      const i = win(s);
      return i < 0 ? null : raw.ganglior_events.filter((e) => e.impulse === 'motion_artifact_segment' && e.tMs >= eT(ep[i]) && e.tMs < eT(ep[i]) + 3e5).length;
    },
    kind: (k) => raw.ganglior_events.filter((e) => e.impulse === k).length,
    ev: (i, k) => (k === 't' ? raw.ganglior_events[+i]?.t : dig(raw.ganglior_events[+i] ?? {}, k)),
    channel: () => {
      use('recording.channel');
      return rec.channel == null ? null : 'ch' + rec.channel;
    },
    pos: (p) => {
      const b = raw.motion.position.breakdown.find((x) => x.position === p);
      use('motion.position.breakdown.*.pct');
      return b?.pct;
    },
    recs: () => L.length,
    epochs: () => raw.timeseries?.epochs?.length,
    sess: (i, k) => {
      const s = L[+i];
      if (!s) return undefined;
      return k === '#start' ? iso(s.recording.startEpochMs).slice(0, 16).replace('T', ' ') : k === '#recMin' ? s.recording.durationSec / 60 : dig(s, k);
    },
    prior: (m) => {
      use('crossNight.metrics.' + m + '.baseline.window');
      return +(raw.crossNight.metrics[m]?.baseline?.window ?? '').replace(/^prior-/, '') || null;
    },
    flat: () => Object.values(raw.crossNight.metrics).length,
    ends: (i) => {
      const s = raw.crossNight.series.at(+i).t0Ms;
      return `${new Date(s).getUTCDate()} ${MON[new Date(s).getUTCMonth()].slice(0, 3)}`;
    },
    provTime: () => (raw.schema.provenance?.generated ?? raw.schema.generated).slice(0, 19).replace('T', ' '),
    build: () => raw.schema.provenance?.buildHash,
    evN: () => raw.ganglior_events.length,
    evDate: (i) => iso(raw.ganglior_events[+i].tMs).slice(0, 10)
  };
  const call = (h, k) => {
    const [n, ...x] = k.slice(1).split('|');
    if (n === 'no') return undefined;
    if (!h[n]) throw Error('no helper ' + n);
    return h[n](...x);
  };
  const exp = { j: { raw, also, get: (k) => (k[0] === '#' ? call(sp, k) : dig(raw, k)) } };
  if (C) {
    const h = C[0];
    exp.c = {
      h,
      get: (k) => {
        const [i, c] = k.split('|'),
          r = C[+i + 1],
          n = h.indexOf(c);
        return !r || n < 0 ? undefined : r[n];
      }
    };
    exp.c.at = (s, c) => {
      const i = win(s);
      return i < 0 ? [] : ['c:' + i + '|' + c];
    };
  }
  if (files.ppi) {
    const rows = files.ppi
      .trim()
      .split(/\r?\n/)
      .slice(1)
      .map((l) => l.split(';'))
      .map((r) => ({ t: r[0] ? Date.parse(r[0] + (r[0].endsWith('Z') ? '' : 'Z')) : NaN, ms: +r[1], hr: r[6] }));
    const h = {
      n: () => rows.length,
      sd: () => {
        if (rows.length < 2) return null;
        const m = h.mean();
        return Math.sqrt(rows.reduce((a, r) => a + (r.ms - m) ** 2, 0) / (rows.length - 1));
      },
      mean: () => (rows.length ? rows.reduce((a, r) => a + r.ms, 0) / rows.length : null),
      rate: (s) => {
        const k = Math.floor((inst(s) - base) / 15e3),
          q = rows.filter((r) => Math.floor((r.t - base) / 15e3) === k);
        return q.length ? (6e4 * q.length) / q.reduce((a, r) => a + r.ms, 0) : null;
      }
    };
    exp.p = { get: (k) => call(h, k) };
  }
  if (files.edf) {
    const H = files.edf,
      ns = +H.slice(252, 256),
      at = 256 + ns * 216,
      h = {
        start: () => {
          const [d, m, y] = H.slice(168, 176).split('.').map(Number),
            [a, b, c] = H.slice(176, 184).split('.').map(Number);
          return Date.UTC(2000 + y, m - 1, d, a, b, c);
        },
        sec: () => +H.slice(236, 244) * +H.slice(244, 252),
        n: () => +H.slice(236, 244),
        rate: () => +H.slice(at, at + 8) / +H.slice(244, 252)
      };
    exp.e = { get: (k) => call(h, k) };
  }
  CUR = { raw, exp, L, C, ep };
  return exp;
}
const NO = (what) => ['j:#no name for ' + String(what).slice(0, 40)];
const f = (name) => (Object.hasOwn(FIELD, name) ? FIELD[name].map((p) => 'j:' + p) : NO(name));
/** The name of a tile is the first or the second part of its box. */
const ALIAS = { 'Pulse HR': 'Pulse rate', 'Perfusion %': 'Perfusion index', Perfusion: 'Perfusion index' },
  own = (k) => ALIAS[k] ?? String(k).replace(/ · your entry$/, '');
const boxed = (x) => {
  const k =
    x.box
      .split(' | ')
      .map(own)
      .find((q) => Object.hasOwn(FIELD, q)) ??
    own(
      Object.keys({ ...FIELD, ...ALIAS })
        .filter((q) => (x.before + ' ').startsWith(q + ' '))
        .sort((a, b) => b.length - a.length)[0]
    );
  return k ? f(k) : NO(x.box + x.before);
};
const T0 = (T) => T.find((y) => /#tlChip\.tl-chip>b$/.test(y.at))?.t,
  nth = (x, T, re) => T.slice(0, T.indexOf(x) + 1).filter((y) => re.test(y.at)).length - 1;
const j =
  (...ps) =>
  (x, m, T, g) =>
    [].concat(ps[g - 1]).map((p) => (/^[a-z]:/.test(p) ? p : 'j:' + p));
/** One lane of a time line at the selected time: the 5-min window in the JSON and in the CSV. */
const lane = (js, csv) => (x, m, T) => {
  const s = T0(T);
  return ['j:#at|' + s + '|' + js, ...(csv && CUR.exp.c ? CUR.exp.c.at(s, csv) : [])];
};
const XN = { rMSSD: 'rmssd', 'SDNN, whole record': 'sdnn', 'ln rMSSD': 'lnRMSSD', 'Pulse rate': 'hr', 'Perfusion index': 'pi', 'Augmentation index': 'ai', 'Strong movement': 'motionRejected' };
const cross = (name, p) => (XN[name] ? ['j:crossNight.metrics.' + XN[name] + '.' + p] : NO(name)),
  X =
    (...ps) =>
    (x, m, T, g) =>
      cross(x.row, ps[g - 1]),
  prior = (name) => (XN[name] ? ['j:#prior|' + XN[name]] : NO(name));
const head = (t) =>
  Object.keys(XN)
    .filter((k) => t.startsWith(k + ' '))
    .sort((a, b) => b.length - a.length)[0];
const POS = [
  [/face up\s*$/, 'supine'],
  [/face down\s*$/, 'prone'],
  [/on end\s*$/, 'upright'],
  [/on its side\s*$/, 'lateral']
];
const LIMIT = 'limit, unit or method',
  NORM = 'norm table or profile field',
  SET = 'setting of the page',
  AX = 'axis or method of a chart',
  NAME = 'name of a value';
const TB = /#metricsTable/,
  TV = /(\.ov-tv|\.kpi-val|\.rs-val|\.proj-value|\.pf-val|\.ps-val)$/;
const min = ['j:recording.durationMin'],
  pulses = ['j:recording.beats'];

/** The row of the event list: the count of the time cells up to this text. */
const EB = /#gangliorBody.*(mono|dim)$/,
  EB0 = /#gangliorBody.*mono$/,
  evRow = (x, T) => T.slice(0, T.indexOf(x) + 1).filter((y) => EB0.test(y.at) && y.col === 0).length - 1;

export const rules = [
  { t: R('^[Aa]pp estimate ~?#N ms'), to: ['j:personalization.expectedRmssd'] },
  { t: R('app estimate ~#N ms'), to: ['j:personalization.expectedRmssd'] },
  { t: R('^rMSSD #N ms\\. The app estimate'), to: ['j:hrv.time.rmssd'] },
  { t: R('app estimate for age #N is ~#N ms'), to: ['j:personalization.profile.age', 'j:personalization.expectedRmssd'] },
  { t: R('^[Aa]pp estimate ~?#N bpm$'), none: 'norm of the resting rate' },
  // ── the side of the page and the texts after a load ──
  { at: /#sidebarDataInfo/, t: R('· #N Hz$'), to: () => f('Sample rate') },
  { at: /#sidebarDataInfo/, t: R('^#N pulses'), to: () => pulses },
  { at: /#sidebarDataInfo/, t: R('^#N bpm'), to: () => f('Pulse rate') },
  { at: /#sidebarDataInfo/, t: R('^#N% analyzable'), to: () => f('Usable signal') },
  { id: 'span', at: /(#sidebarDataInfo|readiness-date-badge$|ctx-why$|#metricsTable.*\.dim$|#ovCover)/, t: R('#N of #N min analysed'), to: j('recording.durationMin', '#recMin') },
  { at: /(#sidebarDataInfo|readiness-date-badge$|ctx-why$)/, t: R('(?:^|· )#N min(?= ·|$)'), to: () => min },
  { at: /(#ovCover|#scopeReadout)/, t: R('^#N min analysed'), to: () => min },
  { at: /#srb(Score|Note)/, t: R('^#N$'), to: () => f('rMSSD') },
  { at: /#alert/, t: R('Analyzed #N sessions? · #N loaded'), to: j('#recs', '#recs') },
  { at: /#alert/, t: R('EDF exported: #N one-second'), to: ['e:#n'] },
  { at: /#alert/, t: R('in #N run\\(s\\); #N samples with no clock or no value and #N tail'), none: 'counts of the EDF writer' },
  { at: /#sessionSwitcher.*sec-label$/, t: R('· #N$'), to: () => ['j:#recs'] },
  { at: /si-date$/, t: /^(\d{4}-\d\d-\d\d \d\d:\d\d)$/, to: (x, m, T) => ['j:#sess|' + nth(x, T, /si-date$/) + '|#start'] },
  { at: /si-q>\.side-val$/, t: R('^#N %$'), to: (x, m, T) => ['j:#sess|' + nth(x, T, /si-date$/) + '|quality.analyzablePct'] },
  { at: /si-sub$/, t: R('^#N of #N min'), to: (x, m, T, g) => ['j:#sess|' + nth(x, T, /si-date$/) + '|' + ['recording.durationMin', '#recMin'][g - 1]] },
  { at: /si-sub>\.side-val$/, t: R('^#N bpm$'), to: (x, m, T) => ['j:#sess|' + nth(x, T, /si-date$/) + '|hrv.time.hr'] },
  { at: /si-sub>\.side-val$/, t: R('^rMSSD #N$'), to: (x, m, T) => ['j:#sess|' + nth(x, T, /si-date$/) + '|hrv.time.rmssd'] },
  // ── the head of the pages ──
  { at: /#ovNight/, t: /^(\d+ \w+ \d{4})$/, to: ['j:#date'] },
  { at: /#ovRange/, t: /^(\d\d:\d\d) to (\d\d:\d\d)$/, to: j('#from', '#till') },
  { at: /#ppId.*>b$/, t: R('^#N min$'), to: (x, m, T) => [['j:#recMin'], min, ['j:#leftMin']][nth(x, T, /#ppId.*>b$/)] ?? NO('the head') },
  { at: /(#ovCover|#ppId|#sumNight)/, t: R('#N gaps, #N min in all'), none: 'gaps with no pulse' },
  { at: /(#ovCover|#ppId|#sumNight)/, t: R('gap of #N min'), to: ['j:#gapMin'] },
  { at: /#deviceLine.*dev-part$/, skip: 'name of a file' },
  // ── the tiles ──
  { at: /proj-value$/, t: R('^#N$'), to: () => f('rMSSD') },
  { at: /pf-val$/, when: (x) => /no limit with a source$|needs ≥5 min$/.test(x.before), t: R('^#N(?: ms)?$'), to: () => f('SDNN'), name: 'j:hrv.time.sdnn' },
  { id: 'none', at: TV, box: /^(Rate doubt|Start and top agree|Signal to noise)/, t: R('^#N(?: %| dB)?$'), none: 'no export has a name for it' },
  { id: 'tile', at: TV, t: R('^#N(?: ?%| ms| bpm| ms²| mL/kg/min| ml/kg/min)?$'), to: boxed, name: 'j:hrv.time.sdnn' },
  { at: /(#puTiles|#ovTiles|#kpiGrid)/, t: R('#N of #N s$'), to: j('#acSec', '#spanSec') },
  { at: /(#puTiles|#quTiles)/, t: R('Of the #N pulses with movement data'), to: ['j:quality.beatsMotionExamined'] },
  { at: /(kpi-sub|pp-r>span)$/, t: R('#N % with all three'), to: ['j:quality.ledAgree3of3Pct'] },
  { at: /kpi-sub$/, t: R('^#N % clean pulses'), to: () => f('Clean pulses') },
  { at: /kpi-sub$/, t: R('corrected: start #N %, top #N %'), none: 'no export has a name for it' },
  { at: /kpi-sub$/, t: R('^of #N windows'), none: 'no export has a name for it' },
  { at: /pp-r>span$/, t: R('[Oo]f #N windows'), none: 'no export has a name for it', idle: 'no made-up record leaves a window out' },
  { at: /(ov-tl|kpi-label|ps-label|\.fmt-m|proj-factor>span|rs-label)$/, t: /(pNN50|DFA α1|SD1\/SD2|SD1|SD2)/, skip: NAME },
  { at: /(kpi-sub|pp-r>span|#slKPI.*st-note)$/, skip: LIMIT },
  // ── the time lines ──
  { at: /(tl-chip>b|Tagb|tl-2nd|Rule\.tl-plot>span|scopeReadout.*)$/, when: (x) => /\d:\d\d/.test(x.t), skip: 'time that the reader selects, or a time axis' },
  { at: /#(tlv|hv-|pu-|qu-)?.*hr\.tl-v>b$/, t: R('^#N$'), to: (x, m, T) => (CUR.raw.recording.startEpochMs == null ? [] : ['p:#rate|' + T0(T)]) },
  { at: /rmssd\.tl-v>b$/, t: R('^#N$'), to: lane('rmssd', 'rmssd_ms') },
  { at: /sdnn\.tl-v>b$/, t: R('^#N$'), to: lane('sdnn', 'sdnn_ms') },
  { at: /pnn50\.tl-v>b$/, t: R('^#N$'), to: lane('pnn50', 'pnn50_pct') },
  { at: /lfhf\.tl-v>b$/, t: R('^#N$'), to: lane('lfhf', 'lfhf') },
  { at: /pi\.tl-v>b$/, t: R('^#N$'), to: lane('pi', 'pi_pct') },
  { at: /mi\.tl-v>b$/, t: R('^#N$'), to: lane('motionIndex', 'motionIndex') },
  { at: /mi\.tl-v$/, t: /^(—)$/, to: lane('motionIndex', 'motionIndex') },
  { at: /led\.tl-v>b$/, t: R('^#N$'), to: lane('ledAgreementPct') },
  { at: /beats\.tl-v>b$/, t: R('^#N$'), to: lane('beats', 'beats') },
  { at: /mot\.tl-v>b$/, t: R('^#N in this window'), to: (x, m, T) => ['j:#inWin|' + T0(T)] },
  { at: /mot\.tl-v$/, t: /^(—)$/, to: ['j:quality.motionRejectedPct'] },
  { at: /(tl-y>\.[tb]|tl-foot>span|tl-name>span(>small)?|tl-tools.*|tl-head.*)$/, skip: AX },
  { at: /#scopeReadout/, t: R('^, light sensor #N of 3'), to: ['j:#sensor'] },
  { at: /#scopeReadout/, skip: SET },
  { at: /scope-tools/, skip: SET },
  { at: /tl-counts>ul>li>a>b$/, box: /pulses found/, t: R('^#N$'), to: () => pulses },
  { at: /tl-counts>ul>li>a>b$/, box: /intervals corrected/, t: R('^#N %$'), to: () => f('Intervals corrected') },
  { at: /tl-counts>ul>li>a>b$/, box: /pulses with strong movement/, t: R('^#N %$'), to: () => f('Strong movement') },
  { at: /tl-counts>ul>li>a>b$/, box: /stretches with strong movement/, t: R('^#N$'), to: ['j:#kind|motion_artifact_segment'] },
  { at: /tl-counts>ul>li>a>b$/, box: /peaks left out/, t: R('^#N$'), to: ['j:quality.droppedBeats'] },
  { at: /tl-counts>ul>li>a>b$/, box: /signal to noise/, t: R('^#N$'), none: 'no export has a name for it' },
  { at: /tl-counts>ul>li>a(>b)?$/, box: /rate doubt/, t: R('#N', 'g'), none: 'no export has a name for it' },
  { at: /tl-counts>ul>li>a$/, t: R('^of #N pulses with strong movement'), to: ['j:quality.beatsMotionExamined'] },
  // ── the variability page ──
  { at: /#poincareStats.*>b$/, t: R('^#N$'), to: (x) => f(x.before.trim() === 'area' ? 'Ellipse area' : x.before.trim()) },
  { at: /#poincareStats/, skip: NAME },
  { at: /mini-h>\.mini-sub$/, t: R('whole recording, #N ms'), to: () => f('rMSSD') },
  { at: /mini-h>\.mini-sub$/, t: R('whole recording, #N bpm'), to: () => f('Pulse rate') },
  { at: /(#trendCard|#trendBody|#tachoBody|#morphTrendBody|#medianBeatBody|#motionCard|#qualityCard|#cnCharts|cn-spark).*(text|lc-x|card-h|mini-h)$/, not: /medianBeatBody.*text$/, skip: AX },
  { at: /Night\.card>\.card-h>\.st-note$/, skip: LIMIT },
  { at: /#hvMore.*pp-bands.*>b$/, t: R('^VLF #N %$'), to: ['j:#band|vlf'] },
  { at: /#hvMore.*pp-bands.*>b$/, t: R('^LF #N %$'), to: ['j:#band|lf'] },
  { at: /#hvMore.*pp-bands.*>b$/, t: R('^HF #N %$'), to: ['j:#band|hf'] },
  { at: /#hvMore.*pp-kv.*td$/, col: 1, t: R('^#N$'), to: (x) => f(x.row) },
  { at: /#hvMore.*pp-kv.*td$/, col: 2, t: R('frequency, #N %$'), to: (x) => ['j:#band|' + x.row.toLowerCase()] },
  { at: /#sumHrv/, skip: NAME },
  // ── the pulse page ──
  { at: /#medianBeatBody.*text$/, t: R('^rise time #N ms$'), to: () => f('Rise time') },
  { at: /#medianBeatBody.*text$/, t: R('^notch(?: time)? #N ms$'), to: () => f('Notch time'), idle: 'the made-up pulse has no second wave' },
  {
    at: /#medianBeatStats.*>b$/,
    t: R('^#N(?: ms)?$'),
    to: (x) => ({ 'Median of': ['j:morphology.medianBeat.nUsed'], 'rise time': f('Rise time'), 'pulse width': f('Pulse width') })[x.before.trim()] ?? NO(x.before)
  },
  { at: /mr-v(>\.dim)?$/, t: R('^#N$'), to: boxed },
  { at: /#motionCard.*q-val$/, box: /Mean movement index/, t: R('^#N$'), to: () => f('Mean movement index') },
  { at: /#motionCard.*q-val$/, box: /Movement sensor/, t: R('^#N Hz$'), to: ['j:motion.accFs'] },
  { at: /#motionCard.*q-sub$/, t: R('^#N samples$'), none: 'samples of the movement sensor' },
  { at: /#motionCard>?.*div>span>b$/, t: R('^#N%$'), to: (x) => ['j:#pos|' + (POS.find(([w]) => w.test(x.before))?.[1] ?? 'no name')] },
  { at: /#motionCard/, skip: LIMIT },
  { at: /#sumPulse/, t: R('Movement data cover #N of the #N pulses'), to: j('quality.beatsMotionExamined', 'recording.beats') },
  // ── the events ──
  { at: EB, t: /^(\d\d:\d\d:\d\d)$/, col: 0, to: (x, m, T) => ['j:#ev|' + evRow(x, T) + '|t'], when: (x) => EB0.test(x.at) },
  { at: EB, col: 2, t: R('^#N$'), to: (x, m, T) => ['j:#ev|' + evRow(x, T) + '|conf'] },
  { at: EB, col: 3, t: R('movement index #N'), to: (x, m, T) => ['j:#ev|' + evRow(x, T) + '|meta.motionIndex'] },
  { at: /g-chip$/, t: R('^#N Strong movement'), to: ['j:#kind|motion_artifact_segment'] },
  { at: /g-chip$/, t: R('^#N Movement starts?'), to: ['j:#kind|movement_onset'] },
  { at: /#gangliorSection.*st-note$/, skip: LIMIT },
  // ── the hero ──
  { at: /readiness-score$/, t: R('^#N$'), to: () => f('rMSSD') },
  { at: /zone-chip$/, t: R('^Perfusion · #N%'), to: () => f('Perfusion index') },
  { at: /zone-chip$/, t: R('^#N% analyzable'), to: () => f('Usable signal') },
  { at: /zone-chip$/, t: R('^#N% strong movement'), to: () => f('Strong movement') },
  { at: /zone-chip>\.rs-label$/, t: R('\\(n #N→#N epochs\\)'), none: 'no export has a name for it' },
  { at: /readiness-note$/, t: R('population prior of #N years'), to: ['j:personalization.assumedDefaults.age'] },
  { at: /(readiness-(tier|note)|proj-(subline|badge)|proj-factor>span>span|proj-factor>span)$/, skip: LIMIT },
  // ── the result table ──
  { at: TB, col: 1, row: /^Start/, t: /^(\d{4}-\d\d-\d\d \d\d:\d\d|—)$/, to: j(['#start']) },
  { at: TB, col: 1, row: /^Channel used/, t: /^(ch\d|—)$/, to: ['j:#channel'] },
  { id: 'table', at: TB, col: 1, t: R('^#N$'), to: (x) => f(x.row), name: 'j:hrv.time.sdnn' },
  { at: TB, col: 4, t: R('analysed part starts #N min later'), to: ['j:#cutMin'] },
  { at: TB, col: 4, t: R('best signal of #N green'), skip: LIMIT },
  { at: TB, col: 4, t: R('#N of #N readable windows'), to: j('pulseAmplitudeVariability.nWindowsValid', 'pulseAmplitudeVariability.nWindowsReadable') },
  { at: TB, col: 3, t: /^—$/, skip: 'no status in this row' },
  { at: TB, when: (x) => x.col !== 1, skip: LIMIT },
  // ── the quality page ──
  { at: /#qualityCard.*q-note$/, t: R('^#N of '), none: 'count of the corrected intervals' },
  { at: /#qualityCard.*q-note$/, t: R(' of #N corrected'), to: () => pulses },
  { at: /#qualityCard.*q-note$/, t: R('\\(#N such peaks'), to: ['j:quality.droppedBeats'] },
  { at: /#qualityCard.*q-note$/, t: R('^#N\\. The score'), to: () => f('Mean movement index') },
  { at: /#qualityCard/, skip: LIMIT },
  { at: /#sumQuality/, t: R('agree on #N % of the pulses'), to: () => f('Light sensors agree') },
  { at: /#sumQuality/, t: R('pulse count differs by #N %'), none: 'comparison with the device intervals' },
  { at: /#sqTableCard.*q-val$/, box: /Mean SQI/, t: R('^#N$'), to: () => f('Mean signal score') },
  { at: /#sqTableCard.*q-val$/, box: /Axis rate/, t: R('^#N(?: ppm)?$'), to: ['j:recording.timing.ppm'] },
  { at: /#sqTableCard.*q-val$/, box: /Reference Δ/, t: R('^#N(?: ms)?$'), to: ['j:validation.meanAbsDevMs'] },
  { at: /#sqTableCard/, t: R('residual spread #N ms'), none: 'spread of the host stamps' },
  { at: /#sqTableCard.*q-val$/, box: /Coverage[\s|]*optical:ppg/, t: R('^#N$'), to: ['j:quality.coveragePct'] },
  { at: /#sqTableCard.*q-val$/, box: /Epoch population[\s|]*optical:ppg/, t: R('^#N$'), to: ['j:#epochs'] },
  { at: /#sqTableCard.*q-val$/, box: /Coverage|population|Flatline|Rail|SNR/, t: R('^#N$'), none: 'fact of the signal quality' },
  { at: /#sqTableCard/, skip: 'list of the files and of the facts' },
  // ── the comparison with the device ──
  { at: /#validationCard.*tbody.*td|#validationCard.*tbody.*\.mono$/, col: 1, row: /^Pulses$/, t: R('^#N$'), to: ['j:validation.beatsCompared'] },
  { at: /#validationCard.*tbody/, col: 1, row: /^Mean interval$/, t: R('^#N ms$'), to: () => f('Mean interval') },
  { at: /#validationCard.*tbody/, col: 1, row: /^SDNN, whole record$/, t: R('^#N ms$'), to: ['j:hrv.time.sdnn'] },
  { at: /#validationCard.*tbody/, col: 1, row: /^rMSSD$/, t: R('^#N ms$'), to: ['j:hrv.time.rmssd'], name: 'j:hrv.time.rmssd' },
  { at: /#validationCard.*tbody/, col: 2, t: R('^#N(?: ms)?$'), none: 'comparison with the device intervals' },
  { at: /#validationCard.*tbody/, col: 3, row: /^Pulses$/, t: R('^#N%$'), none: 'comparison with the device intervals' },
  {
    at: /#validationCard.*tbody/,
    col: 3,
    t: R('^#N%$'),
    to: (x) => ({ 'Mean interval': ['j:validation.dMeanPct'], rMSSD: ['j:validation.dRMSSDPct'], 'SDNN, whole record': ['j:validation.dSDNNPct'] })[x.row] ?? NO(x.row)
  },
  { at: /#validationCard/, t: R('^Self-PPI \\(#N intervals'), to: [['j:validation.beatsCompared', 'p:#n']] },
  { at: /#validationCard/, t: R('agreement #N%'), to: () => f('Mean interval, app and device') },
  { at: /#validationCard/, t: R('no skin contact on #N rows'), none: 'comparison with the device intervals' },
  { at: /#validationCard/, t: R('— #N firmware beats corrected \\(raw firmware rMSSD #N → #N ms\\) against #N on the self side'), none: 'comparison with the device intervals' },
  { at: /#validationCard/, skip: LIMIT },
  // ── the nights ──
  { at: /#cnTiles.*ov-tv$/, t: R('^#N$'), to: boxed },
  { at: /#cnTiles.*span$/, t: /^Newest recording, (\d+ \w{3})$/, to: ['j:#ends|-1'] },
  {
    at: /#cnTiles.*span$/,
    t: R('^#Nσ from the #N recordings before'),
    to: (x, m, T, g) => {
      const k = x.box.split(' | ')[0],
        n = k === 'SDNN' ? 'SDNN, whole record' : k;
      return g === 1 ? cross(n, 'baseline.zLatest') : prior(n);
    }
  },
  { at: /#cnCharts.*mini-sub$/, t: R('mean of #N recordings'), to: ['j:crossNight.window.count'] },
  { at: /cn-head-item$/, t: R(' #Nσ from the mean of the #N recordings'), to: (x, m, T, g) => (g === 1 ? cross(head(x.t), 'baseline.zLatest') : prior(head(x.t))) },
  { at: /#crossNightTable/, col: 2, t: R('^#N$'), to: X('central.mean') },
  { at: /#crossNightTable/, col: 2, t: R('^±#N$'), to: X('central.sd') },
  { at: /#crossNightTable/, col: 2, t: /^±(less than 0\.05)$/, skip: LIMIT },
  { at: /#crossNightTable/, col: 3, t: R('^#N%$'), to: X('central.cv') },
  { at: /#crossNightTable/, col: 4, t: R('^#N$'), to: X('trend.slopePerDay') },
  { at: /#crossNightTable/, col: 5, t: R('^#N$'), to: X('trend.mannKendall.tau') },
  { at: /#crossNightTable/, col: 5, t: R('^p#N$'), to: X('trend.mannKendall.p') },
  { at: /#crossNightTable/, col: 7, t: R('^#Nσ$'), to: X('baseline.zLatest') },
  { at: /#crossNightNote/, t: R('^#N sessions'), to: ['j:crossNight.window.count'] },
  { at: /#crossNightNote/, t: R('over #N noon-to-noon days'), none: 'count of the noon-to-noon days' },
  { at: /#sumNights/, t: R('^#N recordings from'), to: ['j:crossNight.window.count'] },
  { at: /#sumNights/, t: /from (\d+ \w{3}) to (\d+ \w{3})/, to: j('#ends|0', '#ends|-1') },
  { at: /#sumNights/, t: R('In #N of the #N metrics'), none: 'count of the metrics near the baseline' },
  { at: /#sumNights/, t: /±1\.2σ/, skip: LIMIT },
  {
    at: /#sumNights/,
    t: R('^is #Nσ from the mean of the #N recordings'),
    to: (x, m, T, g) => {
      const n = head(
        T.slice(0, T.indexOf(x))
          .filter((y) => /#sumNights/.test(y.at))
          .at(-1)
          .t.match(/([\w ,]+)$/)[1]
          .trim() + ' '
      );
      return g === 1 ? cross(n, 'baseline.zLatest') : prior(n);
    }
  },
  // ── the banner over the results ──
  { at: /ctx-why$/, t: R('· #N pulses'), to: () => pulses },
  { at: /ctx-why$/, t: R('· #N Hz'), to: () => f('Sample rate') },
  { at: /ctx-why$/, t: /· (ch\d) \(best/, to: ['j:#channel'] },
  { at: /ctx-why$/, t: R('· #N × 5-min'), to: ['j:recording.epochs5min'] },
  { at: /ctx-(why|mode|conf|note)$/, skip: LIMIT },
  // ── the profile and the texts around the results ──
  { at: /prof-sublabel/, t: R('detected #N bpm'), to: ['j:personalization.restingHR'] },
  { at: /prof-sublabel/, t: R('detected #N \\('), to: ['j:personalization.vo2maxEst'] },
  { at: /prof-derived-item/, t: R('^~?#N'), none: 'computed from the profile' },
  { at: /(dxp-|prof-|pd-group|#profile|#dexProfilePanel)/, skip: NORM },
  { at: /(#dropZone|select>option)/, skip: SET },
  { at: /#pavCaution/, skip: 'literature or method' },
  { at: /(version-badge|logo-sub|page-sub|\.dxl|privacy-card)/, skip: 'version, license or source' },
  { at: /#said/, skip: 'words of the page', idle: 'each export gives no words' }
];
/** Each column of the CSV against the 5-min windows of the JSON, the intervals and the EDF against the JSON, and the fields of the JSON that hold one quantity two times. */
export const pairs = (exp) => {
  const out = [],
    { raw, C, ep, L } = CUR;
  if (exp.c) {
    if (C.length - 1 !== ep.length) out.push(['c:0|epoch_min', 'j:#no window']);
    ep.forEach((e, i) => {
      for (const [c, k] of Object.entries(COL)) out.push(['c:' + i + '|' + c, 'j:timeseries.epochs.' + i + '.' + k]);
    });
  }
  if (exp.p) out.push(['j:hrv.time.meanRR', 'p:#mean'], ['j:hrv.time.sdnn', 'p:#sd']);
  if (exp.e) {
    if (raw.recording.startEpochMs != null) out.push(['e:#start', 'j:recording.startEpochMs']);
    out.push(['e:#rate', 'j:recording.sampleRateHz']);
  }
  for (const [a, b] of [
    ['quality.motionRejectedPct', 'motion.motionRejectedPct'],
    ['recording.sampleRateHz', 'recording.timing.rate'],
    ['morphology.riseTimeMs', 'morphology.crestTimeMs'],
    ...(raw.personalization?.restingHRBasis === 'record' ? [['personalization.restingHR', 'hrv.time.hr']] : []),
    ['motion.accFs', 'motion.gyroFs'],
    ...(raw.validation
      ? [
          ['quality.deviceAgreementPct', 'validation.deviceAgreementPct'],
          ['validation.correctedPct', 'quality.correctionRatePct']
        ]
      : [])
  ])
    if (dig(raw, a) !== undefined && dig(raw, b) !== undefined) out.push(['j:' + a, 'j:' + b]);
  if (raw.crossNight)
    for (const [i, q] of raw.crossNight.series.entries()) {
      const n = L.findIndex((s) => s.recording.startEpochMs === q.t0Ms);
      for (const [k, p] of [
        ['rmssd', 'hrv.time.rmssd'],
        ['sdnn', 'hrv.time.sdnn'],
        ['lnRMSSD', 'hrv.time.lnRMSSD'],
        ['hr', 'hrv.time.hr'],
        ['pi', 'morphology.perfusionIndexPct'],
        ['ai', 'morphology.augmentationIndexPct'],
        ['motionRejected', 'quality.motionRejectedPct']
      ])
        if (k in q.values) out.push(['j:crossNight.series.' + i + '.values.' + k, 'j:#sess|' + n + '|' + p]);
    }
  return out;
};
export const reviewExports = (files) => {
  return exportsOf({ json: files.json });
};
export const reviewPairs = () => [];
const EV = /pgrv-tlrow>\.tl-t$/,
  evAt = (x, T) => T.slice(0, T.indexOf(x) + 1).filter((y) => EV.test(y.at) && /^\d{4}-/.test(y.t)).length - 1;
const KPI = ['hrv.time.hr', 'hrv.time.rmssd', 'hrv.time.sdnn', 'hrv.time.pnn50', 'hrv.frequency.lfhf', 'quality.analyzablePct', 'quality.ledAgreementPct', 'recording.beats'],
  KV = /pgrv-kpi>\.k-val$/;
export const reviewRules = [
  { id: 'kpi', at: KV, t: R('^#N$'), to: (x, m, T) => [KPI[nth(x, T, KV)] ? 'j:' + KPI[nth(x, T, KV)] : NO('tile')[0]] },
  { at: /k-lab$/, skip: NAME },
  { at: /k-sub$/, t: R('#N of the #N'), none: 'count of the pulses', idle: 'each made-up record has a full count' },
  { at: /pgrv-sub$/, t: R('· #N min'), to: j('recording.durationMin') },
  { at: /pgrv-sub$/, t: R('· #N beats'), to: j('recording.beats') },
  { at: /pgrv-imp$/, t: R('Mean HR #N bpm'), to: j('hrv.time.hr') },
  { at: /pgrv-imp$/, t: R('rMSSD #N ms'), to: j('hrv.time.rmssd') },
  { at: /pgrv-imp$/, t: R('SDNN, whole record #N ms'), to: j('hrv.time.sdnn') },
  { at: /pgrv-sub>strong$/, t: R('^session #N of #N$'), to: j('#nth', 'sessionCount') },
  { at: /pgrv-sec$/, t: R('^Event timeline, all #N sessions$'), to: j('sessionCount') },
  { at: /pgrv-imp$/, t: R('analyzable #N%'), to: j('quality.analyzablePct') },
  { at: /pgrv-imp$/, t: /(?:export|HRV\. .*) (—) no waveform| (—) no waveform/, skip: 'dash of a sentence' },
  { at: /pgrv-(meta|disc)/, t: /(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)/, to: ['j:#provTime'] },
  { at: /pgrv-(meta|disc)/, skip: 'version of the export' },
  { at: EV, t: /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)$/, to: (x, m, T, g) => ['j:#ev' + (g === 1 ? 'Date|' + evAt(x, T) : '|' + evAt(x, T) + '|t')] },
  { at: EV, t: R('^conf #N$'), to: (x, m, T) => ['j:#ev|' + evAt(x, T) + '|conf'] },
  { at: /#proc/, skip: 'words of the page' },
  { at: /pgrv-none$/, t: R('\\+ #N more events'), none: 'count of the events below the list', idle: 'no made-up record has more than 40 events' },
  { at: /select>option$/, skip: SET },
  { at: /(dxp-|prof-|pd-group|#profile|#dexProfilePanel|#dropZone)/, skip: NORM },
  { at: /(version-badge|logo-sub|page-sub|\.dxl|privacy-card)/, skip: 'version, license or source' },
  { shown: false, skip: 'empty tile behind the card of the loaded export' }
];
export const META = /(^|\.)(schema|kernel|reserved|lastModifiedMs)(\.|$)|tMs$|EpochMs$|T0Ms$|offsetMin$|bytes$|medianBeat\.(fs|pre|samples)|pulseAmplitudeVariability\.(windowSec|stepSec|minBeats)$/;
export const EXPORTS = { json: 'JSON', csv: 'CSV of the windows', ppi: 'interval text', edf: 'EDF' };
