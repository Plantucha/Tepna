// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The table of names of EEGDex: which export field holds each number of the page. Page of origin/main 25cf38bcc7.
import { dig } from '../compare.mjs';
const N = '([-−+]?\\d[\\d,]*(?:\\.\\d+)?|[—–])';
const R = (s, f = '') => new RegExp(s.replaceAll('#N', N), f);
const iso = (ms) => new Date(ms).toISOString(),
  DAY = 864e5,
  sec = (s) => s.split(':').reduce((a, v) => a * 60 + +v, 0);
const BANDS = ['delta', 'theta', 'alpha', 'sigma', 'beta'],
  GREEK = { 'δ rel': 'delta', 'θ rel': 'theta', 'α rel': 'alpha', 'σ rel': 'sigma', 'β rel': 'beta' },
  STAGES = ['wake', 'light', 'deep', 'REM'];
const S = 'sleep.',
  Q = 'quality.';

/** One value: its names on the page → its field in the JSON. */
export const FIELD = {};
const def = (names, ...paths) =>
  names.forEach((n) => {
    FIELD[n] = paths;
  });
def(['Sleep efficiency', 'Sleep efficiency (SE)', 'SE'], S + 'sleepEfficiencyPct');
def(['Deep sleep', 'Deep sleep (Deep %)', 'Deep %'], S + 'deepPct');
def(['Light sleep', 'Light sleep (Light %)', 'Light %'], S + 'lightPct');
def(['REM sleep', 'REM sleep (REM %)', 'REM %'], S + 'remPct');
def(['Awake', 'Awake (Wake %)', 'Wake %'], S + 'wakePct');
def(['Time to fall asleep', 'Time to fall asleep (SOL)', 'SOL'], S + 'latencySleepMin');
def(['Time to first REM', 'Time to first REM (REM Lat)', 'REM Lat'], S + 'latencyRemMin');
def(['Awake after sleep onset', 'Awake after sleep onset (WASO)', 'WASO'], S + 'wasoMin');
def(['Awakenings (Awak)', 'Awak', 'awakening', 'awakenings'], S + 'awakenings');
def(['Stage shifts (Shifts)', 'Shifts', 'stage shifts', 'stage shift'], S + 'stageShifts');
def(['REM periods (REM Per)', 'REM Per', 'REM periods', 'REM period'], S + 'remPeriods');
def(['Usable signal', 'Usable signal (% Analyzable)', '% Analyzable'], Q + 'analyzablePct');
def(['Epochs', 'Hypnogram', 'Epoch population'], Q + 'nEpochs');
def(['Sample rate'], 'recording.sampleRateHz');
def(['Contact (% Contact)', '% Contact', 'Contact'], Q + 'refused.contactPct.value');
def(['Frontal asymmetry (FAA)', 'FAA', 'Frontal asymmetry'], Q + 'refused.frontalAsym.value');
def(['Total power', 'Total Power'], S + 'bands.totalPower');
def(['Alpha to theta', 'Alpha to theta (α/θ)', 'α/θ'], S + 'bands.alphaTheta');
def(['Spectral edge', 'Spectral edge (SEF95)', 'SEF95'], S + 'bands.sef95');
def(['Spindles'], S + 'spindleDensity');
def(['Spindle detections', 'spindle detections', 'spindle detection'], S + 'spindlePopulation.detections');
def(['Slow-wave decay', 'Slow-wave decay (SWA Decay)', 'SWA Decay'], S + 'swaDecayPctPerPeriod');
def(['NREM stretches'], S + 'swaPopulation.stretches');
def(['NREM time used'], S + 'spindlePopulation.coveredMin');
def(['Duration'], '#min');
def(['Axis rate'], 'recording.timing.ppm');
def(['stretch with no stage', 'stretches with no stage'], '#runs');
for (const g in GREEK) {
  const b = GREEK[g],
    B = b[0].toUpperCase() + b.slice(1),
    p = b === 'alpha' || b === 'theta' ? [S + 'bands.rel.' + b, S + 'bands.' + b + 'Rel'] : [S + 'bands.rel.' + b];
  def([g, `${B} share`, `${B} share (${g})`], ...p);
}

let CUR = null; // the export of the state in work
export function exportsOf(files) {
  const raw = JSON.parse(files.json),
    also = new Set(),
    use = (...p) => p.forEach((q) => also.add('j:' + q)),
    rec = raw.recording,
    sl = raw.sleep,
    q = raw.quality,
    t0 = rec.startEpochMs,
    H = sl.hypnogram || [],
    P = sl.swaPeriods || [],
    len = sl.epochSec || 30;
  const at = (s) => {
    const base = t0 ?? 0;
    let t = Math.floor(base / DAY) * DAY + sec(s) * 1000;
    while (t < base - 1000) t += DAY;
    return Math.floor((t - base) / 1000 / len);
  };
  /* The last epoch with a time gives the end of the night on the page. */
  const total = () => {
    const e = H.at(-1);
    return e == null ? null : e.tMs == null || t0 == null ? H.length * len : (e.tMs - t0) / 1000 + len;
  };
  const GAP = ['signal-absent', 'no-samples'],
    gap = () => {
      if (q.recordTime) {
        use('quality.recordTime.gapSec');
        return q.recordTime.gapSec;
      }
      const a = H.filter((e) => GAP.includes(e.absentReason)).length * len;
      return a + (total() - H.length * len);
    },
    signal = () => total() - gap();
  const rel = (v) => `${Math.floor(v / 3600)}:${String(Math.floor(v / 60) % 60).padStart(2, '0')}`; // a night with no date shows the time from its start
  const hm = (v) => (v == null ? null : Math.round(v)),
    hOf = (v) => (v == null ? null : Math.floor(hm(v) / 60)),
    mOf = (v) => (v == null ? null : hm(v) % 60);
  const runs = () => {
    const o = [];
    H.forEach((e, i) => {
      const r = e.stage == null ? e.absentReason : null;
      if (!r) return;
      const l = o.at(-1);
      if (l && l[2] === r && l[1] === i - 1) l[1] = i;
      else o.push([i, i, r]);
    });
    return o;
  };
  /* The raster joins neighbour epochs with no stage, for each reason. */
  const joined = () => {
    const o = [];
    for (const l of runs()) {
      if (o.length && o.at(-1)[1] === l[0] - 1) o.at(-1)[1] = l[1];
      else o.push([l[0], l[1]]);
    }
    return o;
  };
  /* The line through the stretches that have a power. The JSON gives each point and not the line. */
  const fit = () => {
    const p = P.filter((x) => x.deltaPower != null);
    if (p.length < 2) return null;
    use('sleep.swaPeriods.*.deltaPower');
    const mx = p.reduce((a, x) => a + x.period, 0) / p.length,
      my = p.reduce((a, x) => a + x.deltaPower, 0) / p.length,
      k = p.reduce((a, x) => a + (x.period - mx) * (x.deltaPower - my), 0) / p.reduce((a, x) => a + (x.period - mx) ** 2, 0);
    return { k, b: my - k * mx };
  };
  const r3 = (v) => (v == null ? null : +v.toFixed(3));
  const sp = {
    date: () => (t0 == null ? null : iso(t0).slice(0, 10)),
    start: () => (t0 == null ? null : iso(t0).slice(0, 19).replace('T', ' ')),
    from: () => (t0 == null ? rel(0) : iso(t0).slice(11, 16)),
    till: () => (t0 == null ? rel(total()) : iso(t0 + total() * 1000).slice(11, 16)),
    min: () => {
      use('recording.durSec');
      return rec.durSec == null ? null : rec.durSec / 60;
    },
    durH: () => {
      use('recording.durSec');
      return hOf(rec.durSec == null ? null : rec.durSec / 60);
    },
    durM: () => {
      use('recording.durSec');
      return mOf(rec.durSec == null ? null : rec.durSec / 60);
    },
    totMin: () => total() / 60,
    sigMin: () => signal() / 60,
    tail: () => {
      use(Q + 'tailSec');
      return q.tailSec;
    },
    spanS: () => {
      use('recording.timing.spanMs');
      return rec.timing.spanMs == null ? null : rec.timing.spanMs / 1000;
    },
    totH: () => hOf(total() / 60),
    totM: () => mOf(total() / 60),
    sigH: () => hOf(signal() / 60),
    sigM: () => mOf(signal() / 60),
    gapH: () => hOf(gap() / 60),
    gapM: () => mOf(gap() / 60),
    gapMin: () => gap() / 60,
    tstH: () => {
      use(S + 'tstHours');
      return hOf(sl.tstHours == null ? null : sl.tstHours * 60);
    },
    tstM: () => {
      use(S + 'tstHours');
      return mOf(sl.tstHours == null ? null : sl.tstHours * 60);
    },
    deep: (s) => {
      use(S + 'hypnogram.*.deepScore');
      return H[at(s)]?.deepScore ?? null;
    },
    swa: (s) => {
      use(S + 'swaPeriods.*.deltaPower');
      const e = at(s);
      return P.find((p) => p.fromEpoch <= e && e < p.toEpoch)?.deltaPower ?? null;
    },
    conf: (s) => raw.ganglior_events.find((v) => v.meta.epoch === at(s))?.conf,
    per: (i, k) => {
      use(S + 'swaPeriods.*.' + k);
      const p = P[+i];
      return p ? p[k] : undefined;
    },
    stretch: (i) => {
      use(S + 'swaPeriods.*.period');
      const p = P[+i];
      return p ? p.period + 1 : undefined;
    },
    perAt: (i) => {
      use(S + 'swaPeriods.*.fromEpoch');
      const e = H[P[+i]?.fromEpoch];
      return e == null ? null : e.tMs == null ? rel(e.epoch * len) : iso(e.tMs).slice(11, 16);
    },
    slope: () => r3(fit()?.k ?? null),
    inter: () => r3(fit()?.b ?? null),
    sloped: () => {
      const v = fit()?.k;
      return v == null ? null : r3(v);
    },
    noSpec: () => {
      const p = sl.bands?.population;
      if (!p) return null;
      use(S + 'bands.population.withBands');
      return q.nEpochs - p.withBands;
    },
    runs: () => runs().length,
    run: (i, k) => runs()[+i]?.[+k],
    span: (i, k) => joined()[+i]?.[+k],
    unst: () => H.filter((e) => e.stage == null).length,
    scored: () => H.filter((e) => e.stage != null).length,
    len: () => H.length,
    n: (k) => H.filter((e) => e.stage === k).length,
    evN: () => raw.ganglior_events.length,
    ev: (i, k) => dig(raw.ganglior_events[+i], k),
    hyp: (i, k) => {
      const e = H[+i];
      return !e ? null : k === 't' ? (e.tMs == null ? null : iso(e.tMs).slice(11, 19)) : e[k];
    },
    why: (r) => {
      use(S + 'absentReasons.' + r);
      return sl.absentReasons?.[r] ?? null;
    },
    whyN: (r) => H.filter((e) => e.absentReason === r).length,
    sum: () => BANDS.reduce((a, b) => a + sl.bands.rel[b], 0),
    build: () => (raw.schema.provenance?.buildHash ?? raw.schema.buildHash ?? '').replace(/^sha256:/, '').slice(0, 12),
    written: () => raw.schema.provenance?.generated ?? raw.schema.generated
  };
  const call = (k) => {
    const [n, ...x] = k.slice(1).split('|');
    if (n === 'no') return undefined;
    if (!sp[n]) throw Error('no helper ' + n);
    return sp[n](...x);
  };
  CUR = { raw, H, P, at };
  return { j: { raw, also, get: (k) => (k[0] === '#' ? call(k) : dig(raw, k)) } };
}
const NO = (what) => ['j:#no name for ' + String(what).slice(0, 40)];
const f = (name) => (Object.hasOwn(FIELD, name) ? FIELD[name].map((p) => 'j:' + p) : NO(name));
/* The name stands in the box of the value, or in the text before it. */
const nameOf = (x) =>
  x.box.split(' | ').find((q) => Object.hasOwn(FIELD, q)) ??
  Object.keys(FIELD)
    .filter((k) => x.before === k || x.before.startsWith(k + ' '))
    .sort((a, b) => b.length - a.length)[0] ??
  null;
/* The text before a dash can hold its reason only. */
const WHY = [
  [/headband montage/, 'Contact'],
  [/frontal pair/, 'Frontal asymmetry']
];
const boxed = (x) => {
  const k = nameOf(x) ?? WHY.find((w) => w[0].test(x.before))?.[1];
  return k ? f(k) : NO(x.box || x.before);
};
const j =
  (...ps) =>
  (x, m, T, g) =>
    [].concat(ps[g - 1]).map((p) => 'j:' + p);
const T0 = (x, T) => {
  const id = x.at.match(/#(\w+Tl)L/)[1];
  return T.find((y) => y.at.includes('#' + id + 'LTagb'))?.t;
};
const SQ = 'fact of the signal quality',
  AX = 'axis or method of a chart',
  LIMIT = 'limit, unit or method',
  LIT = 'literature, model, version or license',
  NAME = 'name of a value';
/* The words of the page for each reason of an epoch with no stage. */
const REASON = {
  'every sample in the epoch is absent': 'signal-absent',
  'a hole inside an otherwise present epoch': 'partial-hole',
  'the epoch never moves, so it carries no spectrum': 'flat-signal',
  'the signal holds one value for part of the epoch': 'flat-run',
  'the stage model refused this record': 'stage-net-refused'
};
const why = (t) => {
  const k = Object.keys(REASON).find((q) => t.includes(q));
  return k ? ['j:#why|' + REASON[k]] : NO(t);
};
const TV = /(\.ov-tv|\.kpi-val|\.eg-row>b|\.eg-an>b|\.eg-line>b)$/,
  SUB = /(\.ov-ts|\.kpi-sub|\.eg-an>div>small|\.eg-line>span>small|\.scope-scale)$/,
  CNT = /tl-counts>ul>li>a>b$/,
  SUM = /eg-sum-r>dd>p$/,
  NOTE = /(\.chart-note|\.eg-nt)$/,
  POW = /\.eg-pow>/;
/* The place of a text between the texts of the same chart. */
const nth = (x, T, re) => T.filter((y) => POW.test(y.at) && re.test(y.t) && /\.v$/.test(y.at) === /\.v$/.test(x.at)).indexOf(x);
const isTst = (x) => /^(Sleep, estimated( \(TST\))?|TST)( \||$)/.test(x.box || x.before),
  pc = '(?: ?(?:%/period|%|/min|Hz|min|epochs?))?',
  big = (x) => x.at.replace(/^.*?(#\w+).*$/, '$1');
const PO = /^(Real samples|Coverage|Flat signal|Flatline share|Rail census|Samples at the limit)/,
  only = (x) => PO.test(x.box || x.before) || / \| (Coverage|Flatline share|Rail census) \| /.test(x.box);
const shared = [
  // ── the head of the pages ──
  { at: /#egSideInfo/, t: /^Channel (.+) · ([\d.]+) Hz$/, to: j('recording.channel', 'recording.sampleRateHz') },
  { at: /#egSideInfo/, t: R('^#N % analyzable'), to: () => f('% Analyzable') },
  { at: /#ovNight/, t: /^(\d{4}-\d\d-\d\d)$/, to: ['j:#date'] },
  { at: /#ovRange/, t: /^(\d{1,2}:\d\d) – (\d{1,2}:\d\d)/, to: j('#from', '#till') },
  { at: /#ovRange/, t: /\((\d+) h (\d\d) min\)$/, to: j('#totH', '#totM') },
  { at: /#ovRange/, t: R('\\(#N min\\)$'), to: ['j:#totMin'] },
  { at: /#ovCover/, t: /^(\d+) h (\d\d) min with signal/, to: j('#sigH', '#sigM') },
  { at: /#ovCover/, t: R('^#N min with signal'), to: ['j:#sigMin'] },
  { at: /#ovCover/, t: R('· #N min without$'), to: ['j:#gapMin'] },
  { at: /#ovCover/, t: /· (\d+) h (\d\d) min without$/, to: j('#gapH', '#gapM'), idle: 'only a gap of one hour or more shows it' },
  { at: /#egStatus/, t: /channel (.+?)(?: ·|$)/, to: ['j:recording.channel'] },
  { at: /#egStatus/, t: R('· #N declared gap\\(s\\), #N s without signal'), to: j('quality.recordTime.gapCount', 'quality.recordTime.gapSec') },
  { at: /#egStatus/, skip: 'name of a file' },
  // ── the tiles, the rows and the list of all numbers ──
  { id: 'tst', at: TV, when: isTst, t: /^(\d+) h (\d\d)(?: min)?$/, to: j('#tstH', '#tstM') },
  { id: 'tst', at: TV, when: isTst, t: R('^#N(?: h| min)?$'), to: ['j:sleep.tstHours'] },
  { at: TV, box: /^Channel/, t: /^(.*\d.*)$/, to: ['j:recording.channel'] },
  { at: TV, when: (x) => x.before === 'Channel', t: /^(.+)$/, to: ['j:recording.channel'] },
  { at: TV, when: (x) => /^Start/.test(x.box || x.before), t: /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d|—)$/, to: ['j:#start'] },
  { at: TV, when: (x) => x.before === 'Duration', t: /^(\d+) h (\d\d) min$/, to: j('#durH', '#durM') },
  { at: TV, when: (x) => /^Duration/.test(x.box), t: R('^#N s$'), to: ['j:recording.durSec'] },
  { id: 'signal', at: TV, when: (x) => /limit of its range$/.test(x.before), t: /^(—)$/, none: SQ },
  { id: 'signal', at: TV, when: only, t: R('^#N(?: %)?$'), none: SQ },
  { id: 'tile', at: TV, t: R('^#N' + pc + '$'), to: boxed },
  { at: SUB, t: R('× #N s, of #N scored'), to: j('sleep.epochSec', 'sleep.scoredEpochs') },
  { at: SUB, t: R('^(?:SE · )?of #N scored epochs'), to: ['j:sleep.scoredEpochs'] },
  { at: SUB, t: R('^#N of #N epochs scored'), to: j('sleep.scoredEpochs', 'quality.nEpochs') },
  { at: SUB, t: R('^of #N s$'), to: ['j:sleep.epochSec'] },
  { at: SUB, t: R('^#N s (?:each|epochs|windows)'), to: ['j:sleep.epochSec'] },
  { at: SUB, box: /(Alpha to theta|α\/θ)/, t: R('median over #N epochs'), to: ['j:sleep.bands.population.ratioEpochs'] },
  { at: SUB, box: /SEF95/, t: R('median over #N epochs'), to: ['j:sleep.bands.population.sefEpochs'] },
  { at: SUB, t: R('^median over #N epochs$'), to: ['j:sleep.bands.population.ratioEpochs'] },
  { at: SUB, t: R('^#N dropped beside'), to: ['j:sleep.spindlePopulation.excludedByHole'] },
  { at: SUB, t: R('^#N measured, #N excluded'), to: j('sleep.swaPopulation.measured', 'sleep.swaPopulation.excluded') },
  { at: SUB, t: R('^#N detections? over #N measured NREM min'), to: j('sleep.spindlePopulation.detections', 'sleep.spindlePopulation.coveredMin') },
  { at: SUB, t: R('^over #N measured NREM min'), to: ['j:sleep.spindlePopulation.coveredMin'] },
  { at: SUB, t: R('· light #N'), to: ['j:sleep.spindlesPerMin.light'] },
  { at: SUB, t: R('· deep #N'), to: ['j:sleep.spindlesPerMin.deep'] },
  { at: SUB, t: R('^least squares over #N NREM stretch'), to: ['j:sleep.swaPopulation.measured'] },
  { at: SUB, t: R('^#N pairs of neighbour'), to: ['j:sleep.stageTransitions.pairs'] },
  { at: SUB, t: /^Channel (.+)$/, to: ['j:recording.channel'] },
  { at: SUB, t: R('#N of #N epochs before sleep onset'), to: j('sleep.unscoredSpans.beforeOnset.unscored', 'sleep.unscoredSpans.beforeOnset.epochs') },
  { at: SUB, t: R('#N of #N epochs from the first to the last sleep'), to: j('sleep.unscoredSpans.sleepPeriod.unscored', 'sleep.unscoredSpans.sleepPeriod.epochs') },
  { at: SUB, t: R('the last #N s fill no whole epoch'), to: ['j:#tail'] },
  { at: /(\.kpi-sub|#modelNow.*p)$/, t: /fitted net ([\w-]+),/, to: ['j:sleep.stageSource.id'] },
  { at: SUB, skip: LIMIT },
  { at: /\.eg-(row|an|line)>span$/, skip: NAME },
  // ── the time lines ──
  { at: /(Tagb|Rule\.tl-plot>(span|\.tl-2nd)|\.eg-at)$/, t: /\d{1,2}:\d\d(:\d\d)?/, skip: 'time that the reader selects, or a time axis' },
  { at: /Lv-deep\.tl-v(>b)?$/, t: R('^#N$'), to: (x, m, T) => ['j:#deep|' + T0(x, T)] },
  { at: /Lv-swa\.tl-v(>b)?$/, t: R('^#N$'), to: (x, m, T) => ['j:#swa|' + T0(x, T)] },
  {
    at: /Lv-conf\.tl-v(>b)?$/,
    when: (x, T) => CUR.raw.ganglior_events.some((e) => e.meta.epoch === CUR.at(T0(x, T))),
    t: R('^#N$'),
    to: (x, m, T) => ['j:#conf|' + T0(x, T)],
    idle: 'only a time at a change of stage shows it'
  },
  { id: 'epoch', at: /Lv-[\w-]+\.tl-v(>b)?$/, t: R('^#N$'), none: 'value of one epoch' },
  { at: /(tl-y>\.[tb]|tl-name>span>small|tl-tools.*|tl-v>small|tl-how|tl-foot.*)$/, skip: AX },
  { id: 'why', at: CNT, box: / \| epochs?: /, t: R('^#N$'), to: (x) => why(x.box) },
  { id: 'count', at: CNT, t: R('^#N$'), to: boxed },
  { at: /\.eg-lg$/, t: R('— #N epochs?$'), to: (x) => why(x.t) },
  {
    at: /#(egRasterCard|egAbsenceCard).*rect>title$/,
    t: R('^epochs? #N–#N ·'),
    to: (x, m, T, g) => ['j:#' + (/egRaster/.test(x.at) ? 'span' : 'run') + '|' + T.filter((y) => big(y) === big(x) && /rect>title$/.test(y.at)).indexOf(x) + '|' + (g - 1)]
  },
  // ── the stages ──
  { at: /\.eg-mx>tbody>tr>td$/, t: R('^#N$'), to: (x) => ['j:sleep.stageTransitions.counts.' + STAGES.find((s) => s.toLowerCase() === x.row.toLowerCase()) + '.' + STAGES[x.col - 1]] },
  {
    at: /\.eg-tb>tbody>tr>td$/,
    t: R('^#N$'),
    to: (x) => {
      const s = 'j:sleep.stageBandPowers.byStage.' + STAGES.find((k) => k.toLowerCase() === x.row.toLowerCase());
      return [x.col === 6 || (x.col === 2 && x.box.split(' | ').length === 3) ? s + '.epochs' : s + '.rel.' + BANDS[x.col - 1]];
    }
  },
  { at: /#egHypnoCard.*eg-lg$/, t: R('^(?:wake|light|deep|REM) #N$'), to: (x) => ['j:sleep.stageCounts.' + x.t.split(' ')[0]] },
  { at: /#egHypnoCard.*eg-lg$/, t: R('^unscored #N$'), to: ['j:quality.nUnscorable'] },
  { at: NOTE, t: R('sign, #N of #N compared epochs'), to: j('sleep.stageSign.changed', 'sleep.stageSign.compared') },
  // ── the spectrum ──
  { at: NOTE, t: R('share of \\(0, 45\\] Hz power, over #N of #N epochs'), to: j('sleep.bands.population.shareEpochs', 'quality.nEpochs') },
  { at: NOTE, t: R('They sum to #N %'), to: ['j:sleep.bands.relSum'] },
  { at: NOTE, t: R('#N of #N epochs? carr(?:y|ies) no spectrum'), to: j('#noSpec', 'quality.nEpochs') },
  // ── the slow waves and the spindles ──
  { at: POW, t: R('^#N$'), when: (x) => /\.v$/.test(x.at), to: (x, m, T) => ['j:#per|' + nth(x, T, /./) + '|deltaPower'] },
  { at: POW, t: R('^#N ep\\.$'), to: (x, m, T) => ['j:#per|' + nth(x, T, /ep\.$/) + '|epochs'] },
  { at: POW, t: /^(\d{1,2}:\d\d)$/, to: (x, m, T) => ['j:#perAt|' + nth(x, T, /^\d{1,2}:\d\d$/)] },
  { at: POW, skip: AX },
  { at: NOTE, t: R('^least squares over #N stretches, slope #N'), to: j('sleep.swaPopulation.measured', '#slope') },
  { at: NOTE, t: R('own least squares, slope #N a stretch from #N at stretch 1'), to: j('#slope', '#inter') },
  { at: NOTE, t: R('^One bar per NREM stretch, #N of #N measured and #N excluded'), to: j('sleep.swaPopulation.measured', 'sleep.swaPopulation.stretches', 'sleep.swaPopulation.excluded') },
  {
    at: /#egSwaCard.*title$/,
    t: R('^stretch #N · epochs #N–#N · #N epochs? · delta power #N$'),
    to: (x, m, T, g) => {
      const i = +m[1] - 1;
      return g === 1 ? ['j:#stretch|' + i] : ['j:#per|' + i + '|' + [0, 0, 'fromEpoch', 'toEpoch', 'epochs', 'deltaPower'][g]];
    }
  },
  { at: /\.eg-den>div>span>small$/, t: R('^over #N min$'), to: (x) => ['j:sleep.spindlePopulation.stageCoveredMin.' + x.box.split(' ')[0].toLowerCase()] },
  { at: /\.eg-den>div>b$/, t: R('^#N /min$'), to: (x) => ['j:sleep.spindlesPerMin.' + x.box.split(' ')[0].toLowerCase()] },
  { at: /\.eg-ax>span$/, skip: AX },
  { at: NOTE, t: R('staircase\\. #N detections? (?:is|are) drawn'), to: ['j:sleep.spindlePopulation.detections'] },
  { at: NOTE, t: R('drawn and #N (?:was|were) dropped'), to: ['j:sleep.spindlePopulation.excludedByHole'] },
  // ── the summary ──
  { at: SUM, t: R('^#N % of the signal is usable: #N of #N epochs'), to: j('quality.analyzablePct', 'sleep.scoredEpochs', 'quality.nEpochs') },
  { at: SUM, t: R('so #N of #N epochs have a stage'), to: j('sleep.scoredEpochs', 'quality.nEpochs') },
  { at: SUM, t: R('one gap of #N min'), to: ['j:#gapMin'], idle: 'each made-up record with a gap has two gaps' },
  { at: SUM, t: R('gaps, #N min in all'), to: ['j:#gapMin'] },
  { at: SUM, t: /with (\d+) h (\d\d) min of sleep/, to: j('#tstH', '#tstM') },
  { at: SUM, t: R('Sleep efficiency is #N %'), to: () => f('SE') },
  { at: SUM, t: R('#N % is deep, #N % is light and #N % is REM'), to: j('sleep.deepPct', 'sleep.lightPct', 'sleep.remPct') },
  { at: SUM, t: R('^(?:Delta|Theta|Alpha|Sigma|Beta).* the largest median share, #N %'), to: (x) => f(x.t.match(/^\w+/)[0] + ' share') },
  { at: SUM, t: R('spectral edge is #N Hz'), to: () => f('SEF95') },
  { at: SUM, t: R('found #N spindles? in #N min of NREM time, #N each minute'), to: j('sleep.spindlePopulation.detections', 'sleep.spindlePopulation.coveredMin', 'sleep.spindleDensity') },
  { at: SUM, t: R('changes by #N % for each NREM'), to: () => f('SWA Decay') },
  { at: SUM, skip: LIT },
  // ── the quality ──
  { at: /#egSqTableCard.*q-val$/, box: /Epoch population/, t: R('^#N$'), to: ['j:quality.nEpochs'] },
  { at: /#egSqTableCard.*q-val$/, box: /Axis rate/, t: R('^#N$'), to: ['j:recording.timing.ppm'] },
  { at: /#egSqTableCard.*sq-qual$/, t: R('^from #N anchors · over #N s'), to: j('recording.timing.anchors', '#spanS') },
  { id: 'signal', at: /#egSqTableCard.*(q-val|sq-foot>.*>b)$/, t: R('^#N$'), none: SQ },
  { at: /#egSqTableCard/, skip: 'text of the list of facts' },
  { at: /#egAbsenceCard.*note$/, t: R('#N stretch(?:es)? holds? #N of #N epochs'), to: j('#runs', 'quality.nUnscorable', 'quality.nEpochs') },
  // ── the rest of the page ──
  { at: /\.dx-fit>text$/, skip: AX },
  { at: /#egBandTimeCard/, skip: AX },
  { at: /(#egSpectro|#egBandsCard|#egSwaCard|#egRasterCard|#egHypno|#egAbsenceCard)/, skip: AX },
  { at: /\.eg-nt$/, skip: LIT },
  { at: /(#modelText|#modelNow|\.dx-page>\.card>\.chart-note|\.logo-sub|\.version-badge|main-content>\.chart-note|#egArchCard.*chart-note|#egAll.*chart-note)/, skip: LIT }
];
/* A night with no result: the page holds no number of a night, and the export button does not work. */
export const refusedRules = [{ at: /(#ovNight|#ovRange)/, t: /^—$/, skip: 'dash of a page with no night' }, { at: /\.section-title>\.st-note$/, skip: LIMIT }, ...shared.filter((r) => r.skip)];
export const rules = [{ at: /#said/, skip: 'name of a file' }, ...shared];
/** The JSON against itself: the counts against the stages of each epoch, and each event against its epoch. */
export const pairs = () => {
  const out = [],
    { raw } = CUR,
    sl = raw.sleep;
  out.push(['j:quality.nEpochs', 'j:#len'], ['j:sleep.scoredEpochs', 'j:#scored'], ['j:quality.nUnscorable', 'j:#unst']);
  if (sl.stageCounts) for (const k of STAGES) out.push(['j:sleep.stageCounts.' + k, 'j:#n|' + k]);
  for (const r in sl.absentReasons || {}) out.push(['j:#why|' + r, 'j:#whyN|' + r]);
  raw.ganglior_events.forEach((e, i) => {
    if (e.meta?.epoch == null) return;
    for (const k of ['tMs', 't', 'stage']) out.push(['j:#ev|' + i + '|' + (k === 'stage' ? 'meta.stage' : k), 'j:#hyp|' + e.meta.epoch + '|' + k]);
  });
  return out;
};
export const reviewExports = exportsOf;
export const reviewPairs = () => [];
// A loaded export has no raw samples, so the page draws no spectrum, no raster, no stretch chart and no list of signal facts.
const DRAWN = /egSwaCard|egSqTableCard|egBandTimeCard|egSpectroCard|egStatus|chart-note|eg-line/;
export const reviewRules = [
  { at: /#egReviewBanner/, t: R('^#N stage-change events? (?:is|are) stored'), to: ['j:#evN'] },
  ...shared.map((r) => (r.idle || !DRAWN.test(String(r.at)) ? r : { ...r, idle: 'the page of a loaded export does not draw it' }))
];
export const META = /(^|\.)(schema|kernel)(\.|$)|(tMs|EpochMs|offsetMin|epochSec|\.epoch)$/;
export const EXPORTS = { json: 'JSON' };
