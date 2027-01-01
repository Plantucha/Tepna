// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The table of names of MotionDex: which export field holds each number of the page. Page of origin/main a80104f204.
import { dig } from '../compare.mjs';
const N = '([-−+]?\\d[\\d,]*(?:\\.\\d+)?|[—–])';
const R = (s, f = '') => new RegExp(s.replaceAll('#N', N), f);
const MON = 'January February March April May June July August September October November December'.split(' '),
  iso = (ms) => new Date(ms).toISOString(),
  DAY = 864e5;
const sec = (s) => s.split(':').reduce((a, v) => a * 60 + +v, 0);

/** One value: its name on the page → its fields in the JSON. */
export const FIELD = {
  'Supine time': ['motion.supineFrac*100', 'motion.dwellFrac.supine*100'],
  'Immobile time': ['motion.immobileFrac*100'],
  'Movement index': ['motion.movementIndex'],
  'Respiratory rate': ['motion.respRateBrpm'],
  'Non-wear time': ['motion.nonwearFrac*100'],
  'Activity counts': ['#total'],
  'Effort present': ['#present'],
  'Rate coverage': ['motion.respRateCoverage*100'],
  'Chest signal quality': ['#sqi|chest'],
  'Arm or wrist quality': ['#sqi|acc'],
  'chest signal quality': ['#sqi|chest'],
  'arm or wrist signal quality': ['#sqi|acc'],
  'Recording span': ['#spanMin'],
  'Epoch population': ['#covered'],
  Seams: ['recording.validity.seams.count'],
  'mean ENMO': ['motion.meanEnmoG'],
  '95th percentile ENMO': ['motion.p95EnmoG'],
  'mean amplitude deviation': ['motion.madG'],
  'mean acceleration': ['motion.meanAccG'],
  'Interdaily stability': ['motion.interdailyStability'],
  'Intradaily variability': ['motion.intradailyVariability'],
  'L5 activity': ['motion.l5EnmoG'],
  'M10 activity': ['motion.m10EnmoG'],
  'Relative amplitude': ['motion.relativeAmplitude'],
  'Cosinor MESOR': ['motion.cosinorMesorG'],
  'Cosinor amplitude': ['motion.cosinorAmplitudeG'],
  'Cosinor acrophase': ['motion.cosinorAcrophaseMin'],
  'Cosinor percentage rhythm': ['motion.cosinorRhythmFrac*100'],
  'Arm acceleration': ['motion.streams.acc'],
  'Chest acceleration': ['motion.streams.chestAcc'],
  'Arm rotation': ['motion.streams.gyro'],
  'Arm magnetic field': ['motion.streams.mag']
};
const POS = { Supine: ['supine'], Side: ['lateral', 'left', 'right'], Prone: ['prone'], Upright: ['upright'], Unknown: ['unknown'] };

let CUR = null; // the export of the state in work
export function exportsOf(files) {
  const W = JSON.parse(files.json),
    also = new Set(),
    use = (...p) => p.forEach((q) => also.add('j:' + q)),
    L = W.recordings || [W];
  /* With two sessions or more the JSON is a list. The page shows the latest session that has a date. */
  const hit = [...L].sort((a, b) => (b.recording.startEpochMs ?? -1) - (a.recording.startEpochMs ?? -1))[0],
    raw = W.recordings ? { ...hit, crossNight: W.crossNight, recordingCount: W.recordingCount } : hit;
  const rec = raw.recording,
    M = raw.motion,
    t0 = rec.startEpochMs,
    act = M.activitySeries || [],
    eff = M.effortSeries || [],
    rate = M.respRateSeries || [];
  const inst = (s) => {
    let t = Math.floor(t0 / DAY) * DAY + sec(s) * 1000;
    while (t < t0 - 1000) t += DAY;
    return t;
  };
  /* The step that holds the time, for a step of `len` seconds. */
  const at = (list, s, len) => list.find((e) => e.tMs <= inst(s) && inst(s) < e.tMs + len * 1000),
    rec30 = act.filter((e) => e.moving != null),
    un = (list) => (list.length ? list : null);
  const sp = {
    start: () => (t0 == null ? null : iso(t0).slice(0, 16).replace('T', ' ')),
    date: () => (t0 == null ? null : `${new Date(t0).getUTCDate()} ${MON[new Date(t0).getUTCMonth()]} ${new Date(t0).getUTCFullYear()}`),
    from: () => (t0 == null ? null : iso(t0).slice(11, 16)),
    till: () => (t0 == null || (rec.durationSec == null && rec.durSec == null) ? null : iso(t0 + dur() * 1000).slice(11, 16)),
    spanMin: () => {
      use('recording.durSec');
      return dur() == null ? null : dur() / 60;
    },
    spanH: () => {
      use('recording.durSec');
      return dur() == null ? null : dur() / 3600;
    },
    total: () => {
      if (!rec30.length) return M.activitySeries ? null : undefined;
      use('motion.activitySeries.*.count');
      return rec30.reduce((a, e) => a + (e.count ?? 0), 0);
    },
    cells: () => act.length,
    still: () => rec30.filter((e) => !e.moving).length,
    moving: () => rec30.filter((e) => e.moving).length,
    covered: () => {
      use('motion.dwellCoveredEpochs');
      return M.activitySeries ? rec30.length : null;
    },
    noSamples: () => act.filter((e) => e.count == null && e.reason == null).length,
    gapMin: () => {
      let n = 0,
        m = 0;
      for (const e of act) {
        n = e.count == null && e.reason == null ? n + 1 : 0;
        m = Math.max(m, n);
      }
      return m / 2;
    },
    effN: () => eff.filter((e) => e.amp != null).length,
    effSteps: () => eff.filter((e) => e.present != null).length,
    present: () => {
      const q = eff.filter((e) => e.present != null);
      if (!q.length) return M.effortSeries ? null : undefined;
      use('motion.effortSeries.*.present');
      return (100 * q.filter((e) => e.present).length) / q.length;
    },
    rates: () => rate.filter((e) => e.brpm != null).length,
    low: () => rate.filter((e) => e.brpm == null && e.reason == null).length,
    why: (r) => rate.filter((e) => e.reason === r).length,
    /* The JSON has one score of the posture stream and one score of the activity stream. */
    sqi: (k) => {
      const chest = k === 'chest';
      if (chest === (M.postureStream === 'chestAcc')) return M.sqi;
      if (!chest && M.streams.acc != null) return M.sqiActivity;
      return null;
    },
    pos: (p) => {
      const d = M.dwellFrac,
        v = POS[p].map((q) => d?.[q]).filter((q) => q != null);
      POS[p].forEach((q) => use('motion.dwellFrac.' + q));
      return v.length ? 100 * v.reduce((a, b) => a + b, 0) : null;
    },
    posMin: (p) => {
      use('motion.dwellCoveredEpochs');
      const v = sp.pos(p);
      return v == null ? null : (v / 100) * M.dwellCoveredEpochs * 0.5;
    },
    posSec: (p) => {
      const v = sp.posMin(p);
      return v == null ? null : v * 60;
    },
    posH: (p) => {
      const v = sp.posMin(p);
      return v == null ? null : v / 60;
    },
    top: () => {
      use('motion.dwellFrac.supine');
      return Math.max(
        ...Object.keys(POS)
          .filter((p) => p !== 'Unknown')
          .map((p) => sp.pos(p) ?? 0)
      );
    },
    act: (s) => {
      use('motion.activitySeries.*.count');
      return at(act, s, 30)?.count ?? null;
    },
    eff: (s) => {
      use('motion.effortSeries.*.amp');
      return at(eff, s, 10)?.amp ?? null;
    },
    rate: (s) => {
      use('motion.respRateSeries.*.brpm');
      return at(rate, s, 30)?.brpm ?? null;
    },
    conf: (s) => {
      use('motion.respRateSeries.*.conf');
      return at(rate, s, 30)?.conf ?? null;
    },
    pres: (s) => at(eff, s, 10)?.present ?? null,
    where: (s) => {
      use('motion.postureRuns.*.pos');
      return (M.postureRuns || []).find((r) => r.startMs <= inst(s) && inst(s) < r.endMs)?.pos ?? null;
    },
    rowsPer: (p) => {
      const n = M.streams[p];
      return n == null ? null : n;
    },
    noRun: () => null,
    runT: (i) => {
      const r = M.postureRuns?.[+i];
      return r ? iso(r.startMs).slice(11, 19) : undefined;
    },
    recs: () => L.length,
    evN: () => L.reduce((a, s) => a + s.ganglior_events.length, 0),
    ev: (i, k) => dig(raw.ganglior_events[+i] ?? {}, k),
    axis: (k) => {
      use('recording.hostAxis.ppm');
      return rec.hostAxis?.stream === k ? rec.hostAxis.ppm : undefined;
    },
    sess: (i, k) => dig(L[+i], k),
    build: () => (W.schema.provenance?.buildHash ?? raw.schema.provenance?.buildHash ?? raw.schema.buildHash ?? '').replace(/^sha256:/, '').slice(0, 12),
    written: () => W.schema?.generated ?? raw.schema.provenance?.generated ?? raw.schema.generated
  };
  const dur = () => rec.durSec ?? null,
    call = (k) => {
      const [n, ...x] = k.slice(1).split('|');
      if (n === 'no') return undefined;
      if (!sp[n]) throw Error('no helper ' + n);
      return sp[n](...x);
    };
  const exp = { j: { raw, also, get: (k) => (k[0] === '#' ? call(k) : dig(raw, k)) } };
  CUR = { raw, L, act, eff, rate, un };
  return exp;
}
const NO = (what) => ['j:#no name for ' + String(what).slice(0, 40)];
const f = (name) => (Object.hasOwn(FIELD, name) ? FIELD[name].map((p) => 'j:' + p) : NO(name));
const boxed = (x) => {
  const k = x.box.split(' | ').find((q) => Object.hasOwn(FIELD, q));
  return k ? f(k) : NO(x.box);
};
const T0 = (T) => T.find((y) => /#tlTagb$/.test(y.at))?.t,
  lane = (h) => (x, m, T) => ['j:#' + h + '|' + T0(T)];
const j =
  (...ps) =>
  (x, m, T, g) =>
    [].concat(ps[g - 1]).map((p) => 'j:' + p);
const PAGEONLY = 'no export has a name for it',
  LIMIT = 'limit, unit or method',
  AX = 'axis or method of a chart',
  NAME = 'name of a value',
  STEP = 'length of a step';
const TV = /(\.ov-tv|\.kpi-val|\.mx-row>b)$/,
  SUB = /(\.ov-ts|\.kpi-sub)$/,
  SUM = /Sum\.mx-sum.*td$/,
  LI = /\.mx-li>b$/,
  FOOT = /\.tl-foot>span$/,
  CNT = /tl-counts>ul>li>a>b$/,
  CNTA = /tl-counts>ul>li>a$/;
const LIQ = /#qualityCards.*\.mx-li>b$/,
  rowsOf = (x, T) => T.slice(0, T.indexOf(x)).filter((y) => LIQ.test(y.at) && y.box.split(' | ')[0] === x.box.split(' | ')[0]).length === 1;
const posOf = (x) => x.box.split(' | ')[0].trim(),
  stream = (x) => ({ 'Arm acceleration': 'acc', 'Chest acceleration': 'chestAcc', 'Arm rotation': 'gyro', 'Arm magnetic field': 'mag' })[x.row || posOf(x)];
const shared = [
  // ── the head of the pages ──
  { at: /#ovCover/, t: R('one gap of at least #N min'), to: ['j:#gapMin'] },
  { at: /#ovNight/, t: /^(\d+ \w+ \d{4})$/, to: ['j:#date'] },
  { at: /#ovRange/, t: /^(\d\d:\d\d) – (\d\d:\d\d)/, to: j('#from', '#till') },
  { at: /#ovRange/, t: R('\\(#N min\\)$'), to: ['j:#spanMin'] },
  { at: /#ovRange/, t: R('\\(#N h\\)$'), to: ['j:#spanH'] },
  // ── the tiles ──
  { id: 'none', at: TV, box: /^Effort amplitude/, t: R('^#N(?: g)?$'), none: PAGEONLY },
  { at: /\.mx-row>b$/, box: /^Streams/, t: R('^ACC #N · GYRO #N · MAGN #N · chest #N$'), to: j('motion.streams.acc', 'motion.streams.gyro', 'motion.streams.mag', 'motion.streams.chestAcc') },
  { id: 'quality', at: TV, box: /^Signal quality/, t: R('^#N×?$'), to: (x) => ['j:#sqi|' + (/chest ACC/.test(x.box) ? 'chest' : 'acc')] },
  { id: 'tile', at: TV, t: R('^#N(?: ?%| br/min| min|×)?$'), to: boxed },
  { at: SUB, t: R('^of #N recorded epochs$'), to: ['j:#covered'] },
  { at: SUB, t: R('^#N of #N epochs'), to: j('#still', '#covered') },
  { at: SUB, t: R('from #N% of the recorded windows'), to: ['j:motion.respRateCoverage*100'] },
  { at: SUB, t: R('· #N breaths?$'), none: PAGEONLY, idle: 'only the page of a recording shows it' },
  { at: SUB, t: R('; #N windows? passed, but too few'), to: ['j:motion.respRateWithheld'], idle: 'only a record with no rate and one window that passed shows it' },
  { at: SUB, t: R('^#N% of epochs have no known posture'), to: ['j:motion.dwellFrac.unknown*100'], idle: 'only the arm or wrist sensor gives an unknown position' },
  { at: SUB, t: R('dynamic g over #N epochs'), to: ['j:#covered'], idle: 'only the page of a recording shows it' },
  { at: SUB, t: R('^of #N judged blocks?'), to: ['j:motion.nonwearBlocksJudged'] },
  { at: SUB, t: R('(?:^|· )#N recorded epochs'), to: ['j:#covered'] },
  { at: SUB, t: R('recorded epochs of #N in the span'), to: ['j:#cells'], idle: 'only the page of a recording shows it' },
  { at: SUB, t: R('#N refused for low coverage'), to: ['j:motion.lowCoverageEpochs'] },
  { at: SUB, t: R('^#N% of the epoch grid recorded'), to: ['j:motion.coveredFrac*100'], idle: 'only the page of an own export shows it' },
  { at: SUB, t: R('^of #N recorded steps'), to: ['j:#effSteps'] },
  { at: SUB, t: R('^with a value, of #N epochs'), to: ['j:#cells'] },
  { at: SUB, skip: LIMIT },
  { at: /\.ov-tv>small$/, t: /of 1$/, skip: LIMIT },
  // ── the time lines ──
  { at: /(Tagb|Rule\.tl-plot>(span|\.tl-2nd))$/, t: /\d\d:\d\d(:\d\d)?/, skip: 'time that the reader selects, or a time axis' },
  { at: /v-eff\.tl-v(>b)?$/, t: R('^#N$'), to: lane('eff') },
  { at: /v-rate\.tl-v(>b)?$/, t: R('^#N$'), to: lane('rate') },
  { at: /v-conf\.tl-v(>b)?$/, t: R('^#N$'), to: lane('conf') },
  { at: /v-mov\.tl-v(>b)?$/, t: R('^#N$'), to: lane('act') },
  { at: /v-pres\.tl-v$/, t: /^(—)$/, to: lane('pres') },
  { at: /v-pos\.tl-v$/, t: /^(—)$/, to: lane('where'), idle: 'only the page of an own export shows it' },
  { at: /v-chest\.tl-v$/, t: /^(—)$/, to: ['j:motion.streams.chestAcc'] },
  { at: /v-arm\.tl-v$/, t: /^(—)$/, to: ['j:motion.streams.acc'], idle: 'only the page of a recording shows it' },
  { at: /(tl-y>\.[tb]|tl-name>span>small|tl-tools.*|tl-v>small)$/, skip: AX },
  { at: FOOT, t: R('^effort floor, #N g'), to: ['j:motion.effortFloorG'] },
  { at: FOOT, t: R('^#N epochs? of 30 s ha(?:s|ve) no samples'), to: ['j:#noSamples'] },
  { at: FOOT, skip: AX },
  // ── the counts below the time lines ──
  { at: CNT, box: /effort amplitude, RMS/, t: R('^#N g$'), none: PAGEONLY, idle: 'only the page of a recording shows it' },
  { at: CNT, box: /activity counts/, t: R('^#N$'), to: () => f('Activity counts'), idle: 'only the page of a recording shows it' },
  { at: CNT, box: /recorded steps have effort/, t: R('^#N %$'), to: () => f('Effort present') },
  { at: CNT, box: /signal quality/, t: R('^#N of 1$'), to: (x) => f(x.box.split(' | ')[1]) },
  { at: CNT, box: /with a rate/, t: R('^#N$'), to: ['j:#rates'] },
  { at: CNT, box: /effort amplitude$/, t: R('^#N$'), to: ['j:#effN'] },
  { at: CNT, box: /no periodic signal/, t: R('^#N$'), to: ['j:#why|no-periodicity'] },
  { at: CNT, box: /slower movement/, t: R('^#N$'), to: ['j:#why|slower-period'] },
  { at: CNT, box: /low confidence/, t: R('^#N$'), to: ['j:#low'] },
  { id: 'count', at: CNT, t: R('^#N(?: g| %)?$'), to: boxed },
  { at: CNT, t: /of 1$/, skip: LIMIT },
  { at: CNTA, skip: NAME },
  // ── the cards ──
  { at: /card-h>\.st-note$/, t: R('^of #N recorded epochs$'), to: ['j:#covered'] },
  { at: LI, box: /^(Supine|Side|Prone|Upright|Unknown) /, t: R('^#N %$'), to: (x) => ['j:#pos|' + posOf(x)] },
  { at: /\.mx-li>b>small$/, t: R('^· #N min$'), to: (x) => ['j:#posMin|' + posOf(x)] },
  { at: /\.mx-li>b>small$/, t: R('^· #N h$'), to: (x) => ['j:#posH|' + posOf(x)] },
  { at: /\.mx-li>b>small$/, t: R('^· #N seconds?$'), to: (x) => ['j:#posSec|' + posOf(x)] },
  { at: LIQ, box: /^(Not read|Absent|Not applicable|Read)/, t: R('^#N$'), none: 'count of the list of facts', idle: 'only the page of a recording shows it' },
  { at: LIQ, t: R('^#N %$'), none: PAGEONLY, idle: 'only the page of a recording shows it' },
  { at: LIQ, t: R('^#N$'), when: (x, T) => x.t !== '—' || rowsOf(x, T), to: boxed },
  { at: LIQ, t: /^(—)$/, none: PAGEONLY, idle: 'only the page of a recording shows it' },
  { at: /\.mx-fn$/, t: R('#N steps? ha(?:s|ve) a rate'), to: ['j:#rates'] },
  { at: /\.mx-fn$/, t: R('#N steps? ha(?:s|ve) an amplitude'), to: ['j:#effN'] },
  { at: /\.mx-fn$/, t: R('#N epochs? ha(?:s|ve) movement'), to: ['j:#moving'] },
  { at: /\.mx-(fn|fy>span|fx>span|fx>\.odd)$/, skip: AX },
  { at: /\.mx-none$/, t: R('^#N epochs with movement'), to: ['j:#moving'] },
  { at: /\.mx-none$/, skip: 'dash of a card with no data' },
  // ── the summary tables ──
  { at: SUM, t: R('^#N of$'), to: ['j:#moving'] },
  { at: SUM, t: R('^#N epochs? ha(?:s|ve) movement'), to: ['j:#covered'] },
  { at: SUM, t: R('^#N breaths a minute'), to: () => f('Respiratory rate') },
  { at: SUM, t: R('^#N % of the recorded epochs'), to: ['j:#top'] },
  { at: SUM, t: R('#N % of them have no known position'), to: ['j:motion.dwellFrac.unknown*100'] },
  { at: SUM, t: R('^#N min\\.'), to: ['j:#gapMin'] },
  { at: SUM, t: R('#N epochs? ha(?:s|ve) too few samples'), to: ['j:motion.lowCoverageEpochs'] },
  { at: SUM, t: R('; #N windows? passed, but too few'), to: ['j:motion.respRateWithheld'] },
  { at: SUM, skip: LIMIT },
  { at: /Sum\.mx-sum.*th$/, skip: NAME },
  { id: 'rhythm', at: /mx-t>tbody>tr>td>b$/, col: 1, t: R('^#N$'), when: (x) => !stream(x), to: (x) => f(x.row) },
  { id: 'axis', at: /mx-t>tbody>tr>td>b$/, col: 1, t: R('^#N$'), to: (x) => ['j:#axis|' + stream(x), ...(stream(x) === CUR.raw.recording.hostAxis?.stream ? ['j:recording.timing.ppm'] : [])] },
  { at: /#mxPositionCard.*mx-lg$/, t: R('^(?:Supine|Side|Prone|Upright|Unknown) #N%$'), to: (x) => ['j:#pos|' + x.t.split(' ')[0]] },
  { at: /\.mx-lg$/, skip: STEP },
  // ── the rest of the page ──
  { at: /(#mxEffort|#sec-input)/, skip: 'literature or name of a file' },
  { at: /(version-badge|logo-sub|main-content>\.chart-note)$/, skip: 'version, license or source' }
];
export const rules = [
  { at: /(#mxStatus|#said)/, t: R('· #N sessions held$'), to: ['j:#recs'] },
  { at: /#said/, t: R('^Exported #N sessions'), to: ['j:#recs'] },
  { at: /(#mxStatus|#said)/, t: R('^#N of #N file\\(s\\)'), none: 'count of the loaded files' },
  { at: /(#mxStatus|#said)/, skip: 'name of a file' },
  { at: /mx-t>tbody>tr>td>b$/, col: 2, t: R('^#N$'), none: 'gap time of a stream' },
  { at: /#mxSensorCard.*q-val$/, box: /Mean SQI \| motion:chest/, t: R('^#N$'), to: ['j:#sqi|chest'] },
  { at: /#mxSensorCard.*q-val$/, box: /Mean SQI \| motion:acc/, t: R('^#N$'), to: ['j:#sqi|acc'] },
  {
    at: /#mxSensorCard.*q-val$/,
    box: /Axis rate/,
    t: R('^#N(?: ppm)?$'),
    to: (x) => {
      const k = { chest: 'chestAcc' }[x.box.match(/motion:(\w+)/)[1]] ?? x.box.match(/motion:(\w+)/)[1];
      return ['j:#axis|' + k, ...(k === CUR.raw.recording.hostAxis?.stream ? ['j:recording.timing.ppm'] : [])];
    }
  },
  { at: /#mxSensorCard.*q-val$/, box: /Epoch population \| motion:(acc|chest)/, t: R('^#N$'), to: ['j:#covered'] },
  { at: /#mxSensorCard.*q-val$/, box: /(Coverage|Flatline share|Epoch population)/, t: R('^#N$'), none: 'fact of the signal quality' },
  { at: /#mxSensorCard/, skip: 'list of the files and of the facts' },
  ...shared
];
/** The events against the runs of position, and the list of nights against each recording. */
export const pairs = () => {
  const out = [],
    { raw, L } = CUR,
    M = raw.motion;
  if (M.dwellFrac) out.push(['j:motion.supineFrac', 'j:motion.dwellFrac.supine']);
  if (M.activitySeries) out.push(['j:#covered', 'j:motion.dwellCoveredEpochs']);
  raw.ganglior_events.forEach((e, i) => {
    if (e.impulse !== 'posture_change') return;
    const n = (M.postureRuns || []).findIndex((r) => r.startMs === e.tMs);
    out.push(['j:#ev|' + i + '|tMs', n < 0 ? 'j:#noRun' : 'j:motion.postureRuns.' + n + '.startMs'], ['j:#ev|' + i + '|t', 'j:#runT|' + n]);
  });
  if (raw.crossNight)
    for (const [i, q] of raw.crossNight.series.entries()) {
      const n = L.findIndex((s) => s.recording.startEpochMs === q.t0Ms);
      for (const [k, p, m] of [
        ['movementIndex', 'motion.movementIndex', 1],
        ['immobileFrac', 'motion.immobileFrac', 100],
        ['sqiConf', 'motion.sqi', 1],
        ['supineFrac', 'motion.supineFrac', 100],
        ['respRate', 'motion.respRateBrpm', 1]
      ])
        if (k in q.values) out.push(['j:crossNight.series.' + i + '.values.' + k, 'j:#sess|' + n + '|' + p, m]);
    }
  return out;
};
export const reviewExports = exportsOf;
export const reviewPairs = () => [];
export const reviewRules = [
  { at: /#mxReviewBanner/, t: R('^The file stores #N sessions'), to: ['j:#recs'] },
  { at: /#mxReviewBanner/, t: /starts (\d{4}-\d\d-\d\d \d\d:\d\d)\./, to: ['j:#start'] },
  { at: /#mxReviewBanner/, t: R('^#N posture-change events'), to: ['j:#evN'] },
  { at: /#mxReviewBanner/, t: /made it: ([0-9a-f]+)\./, to: ['j:#build'] },
  { at: /#mxReviewBanner/, t: /Written (\S+Z)\./, to: ['j:#written'] },
  { at: /(#mxStatus|#said)/, t: R('· #N sessions?$'), to: ['j:#recs'] },
  { at: /(#mxStatus|#said)/, skip: 'name of a file' },
  { at: /#mxSensorCard/, skip: 'text of the page' },
  ...shared
];
export const META = /(^|\.)(schema|kernel|reserved|ingest)(\.|$)|(tMs|startMs|endMs|EpochMs|t0Ms|offsetMin|bytes|CadenceSec|EpochSec|WindowSec|postureRule)$/;
export const EXPORTS = { json: 'JSON' };
