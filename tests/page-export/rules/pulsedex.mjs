// SPDX-License-Identifier: Apache-2.0
// The table of names of PulseDex: which export field holds each number of the page. Page of origin/main 0f89d5c294.
import { csvRows, dig } from '../compare.mjs';
const N = '([-−+]?\\d[\\d,]*(?:\\.\\d+)?|[—–])';
const R = (s, f = '') => new RegExp(s.replaceAll('#N', N), f);
const MON = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' '),
  iso = (ms) => new Date(ms).toISOString();

/** One row of the result table: name in the table and in the CSV → field of the summary JSON, column of the daily line, factor from the line to the summary, field of the bus JSON. */
export const ROWS = {
  Duration: ['durMin', 'Duration min', 1, 'recording.durationMin'],
  Coverage: ['coverage', 'Coverage %', 1, 'recording.coveragePct'],
  Artifacts: ['artifactPct', 'Artifacts %', 1, 'recording.artifactPct'],
  'N (beats)': ['N', null, 1, 'recording.beats'],
  'Mean RR': ['meanRR', 'Mean RR', 1, 'hrv.time.meanRR'],
  'Median RR': ['median'],
  HR: ['hr', 'Measurement HR', 1, 'hrv.time.hr'],
  SDNN: ['sdnn', 'SDNN', 1, 'hrv.time.sdnn'],
  rMSSD: ['rmssd', 'rMSSD', 1, 'hrv.time.rmssd'],
  pNN50: ['pnn50', 'pNN50', 1, 'hrv.time.pnn50'],
  NN50: ['nn50'],
  SDANN: ['sdann', 'SDANN'],
  'SDNN index': ['sdnnIdx', 'SDNN index'],
  CV: ['cv', 'CV'],
  MxDMn: ['mx', 'MxDMn', 1000],
  Mode: ['mode_ms', 'Mode', 1000],
  AMo50: ['amo50', 'AMo50'],
  'Min RR': ['min'],
  'Max RR': ['max'],
  'Q1 (25th)': ['q25'],
  'Q3 (75th)': ['q75'],
  'Total Power': ['tp', 'Total power'],
  'HF Power': ['hf', 'HF', 1, 'hrv.frequency.hf'],
  'LF Power': ['lf', 'LF', 1, 'hrv.frequency.lf'],
  'VLF Power': ['vlf', 'VLF', 1, 'hrv.frequency.vlf'],
  'LF/HF': ['lfhf', 'LF/HF', 1, 'hrv.frequency.lfhf'],
  'HF nu': ['hfnu'],
  'LF nu': ['lfnu'],
  SD1: ['sd1', 'SD1', 1, 'hrv.poincare.sd1'],
  SD2: ['sd2', 'SD2', 1, 'hrv.poincare.sd2'],
  'SD1/SD2': ['sd1sd2'],
  'Ellipse Area': ['ellArea'],
  'ln(rMSSD)': ['lnrmssd', 'ln(rMSSD)', 1, 'hrv.time.lnRMSSD'],
  'Baevsky SI': ['si', 'Baevsky SI'],
  'VO₂ base': ['vo2base'],
  'VO₂ adj': ['vo2adj', 'VO2 adj'],
  'VO₂ GT': ['vo2gt'],
  Coherence: ['coherence', 'Coherence index'],
  'ANS SNS': ['sns', 'ANS balance(SNS)'],
  'ANS PSNS': ['psns', 'ANS balance(PSNS)'],
  'SNS bal': ['snsBal', null, 1, 'summary.snsBal'],
  'PSNS bal': ['psnsBal', null, 1, 'summary.psnsBal'],
  ABS: ['abs'],
  'PNS Effic': ['pnse'],
  'SNS/PSNS over pNN50': ['otr'],
  'RSA Proxy': ['rsa'],
  'Resp Rate': ['respRate', 'Resp Rate'],
  'DFA α1': ['dfa1', 'DFA a1'],
  'DFA α2': ['dfa2', 'DFA a2'],
  SampEn: ['sampen', 'SampEn'],
  'Tri Index': ['triIdx', 'Tri Index'],
  TINN: ['tinn', 'TINN'],
  'Decel Cap': ['dc', 'Decel Cap'],
  'Accel Cap': ['ac', 'Accel Cap'],
  PIP: ['pip', 'PIP %'],
  IALS: ['ials'],
  PSS: ['pss'],
  PAS: ['pas'],
  'Clean signal': ['health', 'Health']
};
/** The daily line gives these values from the median or the representative 5-min window, and the summary gives both. The value of the line → field of the summary. */
const LINE5 = {
  'Measurement HR': 'dispHr',
  'Mean RR': 'dispMeanRR',
  SDNN: 'dispSd',
  rMSSD: 'dispRm',
  pNN50: 'dispPn',
  CV: 'expCv',
  MxDMn: 'expMx',
  Mode: 'expMo',
  AMo50: 'expAmo',
  SD1: 'expSd1',
  SD2: 'expSd2'
};

let W = null; // the summary JSON of the state in work
export function exportsOf(files) {
  const raw = JSON.parse(files.json),
    also = new Set(),
    use = (p) => also.add('j:' + p),
    C = files.csv ? csvRows(files.csv) : null,
    L = files.line ? csvRows(files.line) : null;
  W = files.sum ? JSON.parse(files.sum) : null;
  /* With two recordings or more the summary JSON is a list. The page shows the one that the bus JSON names. */
  const S = W && (W.recordings ? W.recordings.find((r) => r.t0Ms === raw.recording.startEpochMs) : W);
  if (W && !S) throw Error('no recording of the summary has the start of the bus export');
  const list = (S && [...(S.shortWindows || []), ...(S.clockSeamWindows || []), ...(S.ectopicRunWindows || [])]) || [],
    recs = W?.recordings || null;
  const sp = {
    refused: (why) => (why ? list.filter((q) => (q.reason ?? q.why) === why).length : list.length),
    windows: () => S.nWindows + list.length,
    irregular: () => (S.rmssdWindows ? S.rmssdWindows.of - S.rmssdWindows.read : null),
    hours: () => (S.durMin == null ? null : S.durMin / 60),
    spanMin: () => S.triIdxSpanMin,
    pairs: () => (S.diffsKept == null ? null : S.diffsKept + S.diffsPremature),
    removedPct: () => (S.nRemoved == null ? null : (100 * S.nRemoved) / (S.N + S.nRemoved)),
    kept: () => (S.coverage != null ? S.coverage : (100 * S.N) / (S.N + S.nRemoved)),
    clock: () => (S.t0Ms == null ? null : iso(S.t0Ms).slice(11, 16)),
    when: () => (S.t0Ms == null ? null : iso(S.t0Ms).slice(0, 16).replace('T', ' ')),
    md: () => (S.t0Ms == null ? null : MON[new Date(S.t0Ms).getUTCMonth()] + ' ' + new Date(S.t0Ms).getUTCDate()),
    why: (i) => words(S.modeWhy)[+i],
    at: (f, hm) => S.windows?.find((w) => iso(S.t0Ms + w.tMin * 60000).slice(11, 16) === hm)?.[f],
    end: (hm) => {
      const w = S.windows?.find((q) => iso(S.t0Ms + q.tMin * 60000).slice(11, 16) === hm);
      return w && iso(S.t0Ms + Math.min(S.durMin, w.tMin + 5) * 60000).slice(11, 16);
    },
    score: (i) => [S.sns, S.psns].filter((v) => v > 0)[+i],
    start: (hm) => (S.windows?.some((w) => iso(S.t0Ms + w.tMin * 60000).slice(11, 16) === hm) ? hm : undefined),
    date: () => (S.t0Ms == null ? null : iso(S.t0Ms).slice(0, 10)),
    clockEnd: () => (S.t0Ms == null ? null : iso(S.t0Ms + S.durMin * 60000).slice(11, 16)),
    day: (k) => iso(W.crossNight.window[k]).slice(0, 10),
    recs: () => recs?.length,
    rec: (i, k) => (k === '#when' ? iso(recs[+i].t0Ms).slice(0, 16).replace('T', ' ') : recs[+i]?.[k]),
    left: () => {
      const q = W.crossNight.rowSelection;
      return q.rowsGiven - q.rowsTrended;
    }
  };
  const spJ = {
    date: () => iso(raw.recording.startEpochMs).slice(0, 10),
    at: (f, hm) => raw.timeseries?.epochs?.find((w) => iso(raw.recording.startEpochMs + w.tMin * 60000).slice(11, 16) === hm)?.[f],
    when: () => iso(raw.recording.startEpochMs).slice(0, 16).replace('T', ' '),
    hours: () => {
      use('recording.durationMin');
      return raw.recording.durationMin == null ? null : raw.recording.durationMin / 60;
    },
    provTime: () => (raw.schema.provenance?.generated ?? raw.schema.generated).slice(0, 19).replace('T', ' ')
  };
  const call = (h, k) => {
    const [n, ...x] = k.slice(1).split('|');
    if (n === 'no') return undefined;
    if (!h[n]) throw Error('no helper ' + n);
    return h[n](...x);
  };
  const exp = { j: { raw, also, get: (k) => (k[0] === '#' ? call(spJ, k) : dig(raw, k)) } };
  if (S) exp.s = { get: (k) => (k[0] === '#' ? call(sp, k) : dig(S, k)) };
  if (W)
    exp.w = {
      get: (k) =>
        k.startsWith('#xday|')
          ? W.crossNight?.series.map((q) => q.values[k.split('|')[1]]).filter((v) => v != null)[+k.split('|')[2]]
          : k.startsWith('#prior|')
            ? +(dig(W, k.slice(7)) ?? '').replace(/^prior-/, '') || null
            : dig(W, k)
    };
  /* The value cell of the artifact row holds two numbers. `name#2` is the second one, and `note|name|i` is one number of the notes. */
  if (C) {
    const by = new Map(C.slice(1).map((r) => [r[0], r]));
    exp.c = {
      by,
      get: (k) => {
        const n = k.split('|');
        if (n[0] === 'note') {
          const r = by.get(n[1]);
          return r ? words(r[6])[+n[2]] : undefined;
        }
        const [name, at] = k.split('#'),
          r = by.get(name);
        if (!r) return undefined;
        const m = r[1].match(/^(\S+) \((\d+)\)$/);
        return m ? m[at ? +at : 1] : at ? undefined : r[1];
      }
    };
  }
  if (L) {
    const h = L[0],
      mode = h.indexOf('Recording mode'),
      own = L.slice(1).filter((r) => r[mode] !== '' && r[mode] !== undefined),
      rows = new Map(L.slice(1).map((r) => [r[0], r]));
    if (own.length !== 1) throw Error('the daily line holds ' + own.length + ' rows of PulseDex');
    exp.l = {
      get: (k) => {
        const m = k.match(/^@(.*)\|(.*)$/),
          r = m ? rows.get(m[1]) : own[0],
          i = h.indexOf(m ? m[2] : k);
        return !r || i < 0 ? undefined : r[i];
      }
    };
  }
  return exp;
}
/** The numbers of a text of an export, in order. A time of the day is one word. */
const words = (t) => [...String(t ?? '').matchAll(/\d\d:\d\d|\d[\d,]*(?:\.\d+)?/g)].map((m) => m[0]);
const NO = (what) => ['j:#no name for ' + String(what).slice(0, 40)];
/** One row of the result table, in each export that holds the same quantity. */
const cellOf = (name) => {
  const r = ROWS[name];
  if (!r) return NO(name);
  const line = r[1] && !(r[1] in LINE5) && r[1] !== 'Health' ? ['l:' + r[1]] : [];
  return ['s:' + r[0], 'c:' + name, ...line, ...(r[3] ? ['j:' + r[3]] : [])];
};
/** One value of the 5-min windows: field of the summary and column of the daily line. */
const five = (line) => ['s:' + LINE5[line], 'l:' + line];
const TILE = {
  SDNN: () => five('SDNN'),
  rMSSD: () => five('rMSSD'),
  pNN50: () => five('pNN50'),
  'Mean heart rate': () => five('Measurement HR'),
  'HF share of LF + HF': () => cellOf('HF nu'),
  'VO₂max, estimated': () => cellOf('VO₂ adj'),
  Beats: () => cellOf('N (beats)')
};
/** The name on the page → the name in the table of the exports. */
const PAGE = {
  'Heart rate': 'HR',
  'Mean beat interval': 'Mean RR',
  'Median beat interval': 'Median RR',
  'Shortest beat interval': 'Min RR',
  'Longest beat interval': 'Max RR',
  'HF power': 'HF Power',
  'LF power': 'LF Power',
  'VLF power': 'VLF Power',
  'Total power': 'Total Power',
  'HF share of LF + HF': 'HF nu',
  'LF share of LF + HF': 'LF nu',
  'VO₂max, estimated from the heart rate': 'VO₂ base',
  'VO₂max, estimated': 'VO₂ adj',
  'VO₂max from a laboratory': 'VO₂ GT',
  'Acceleration capacity': 'Accel Cap',
  'Deceleration capacity': 'Decel Cap',
  'Short-term scaling, DFA α1': 'DFA α1',
  'Long-term scaling, DFA α2': 'DFA α2',
  'Baevsky stress index': 'Baevsky SI',
  'Breathing rate': 'Resp Rate',
  'Corrected beats': 'Artifacts',
  'Triangular index': 'Tri Index',
  'Sample entropy': 'SampEn',
  'Sympathetic score': 'ANS SNS',
  'Parasympathetic score': 'ANS PSNS',
  'Autonomic balance score': 'ABS',
  'rMSSD to SDNN score': 'Coherence',
  'SNS balance, LF ÷ HF': 'SNS bal',
  'PSNS balance, HF ÷ LF': 'PSNS bal',
  Beats: 'N (beats)'
};
const rowOf = (name) => cellOf(PAGE[name] ?? name),
  tile = (name) => (Object.hasOwn(TILE, name) ? TILE[name]() : rowOf(name)),
  boxed = (x) => tile(x.box.split(' | ')[0]);
const NOFIELD = ['rMSSD vs baseline', 'SDNN z-score', 'rMSSD ÷ heart rate'],
  isNone = (x) => NOFIELD.includes(x.box.split(' | ')[0]);
const nth = (x, T, re) => T.slice(0, T.indexOf(x) + 1).filter((y) => re.test(y.at)).length - 1;
const s =
  (...ps) =>
  (x, m, T, g) =>
    [].concat(ps[g - 1]).map((p) => (/^[a-z]:/.test(p) ? p : 's:' + p));
const BARS = ['VLF Power', 'LF Power', 'HF Power'],
  CMP = { 'Mean interval': 'Mean RR', Rate: 'HR', SDNN: 'SDNN', rMSSD: 'rMSSD', pNN50: 'pNN50' };
const XN = {
  rMSSD: 'rmssd',
  SDNN: 'sdnn',
  'ln rMSSD': 'lnRMSSD',
  'Mean heart rate': 'hr',
  'Short-term scaling, DFA α1': 'dfaAlpha1',
  'Long-term scaling, DFA α2': 'dfaAlpha2',
  'Baevsky stress index': 'si'
};
/** The words of the page for the reason that a window has no values → the code in the exports. */
const CAUSE = { 'no beats': 'no-beats', 'too few beats': 'short-window', 'a break in the clock': 'clock-seam', 'runs of beats that the app could not correct': 'ectopic-run' };
const cross = (name, p) => (XN[name] ? ['w:crossNight.metrics.' + XN[name] + '.' + p] : NO(name)),
  X =
    (...ps) =>
    (x, m, T, g) =>
      cross(x.row, ps[g - 1]);
const head = (x) =>
  Object.keys(XN)
    .filter((k) => x.t.startsWith(k + ' '))
    .sort((a, b) => b.length - a.length)[0];
const note =
  (name, ...ps) =>
  (x, m, T, g) => [...[].concat(ps[g - 1]).map((p) => (/^[a-z]:/.test(p) ? p : 's:' + p)), 'c:note|' + name + '|' + NOTE(name, x, m, g)];
/** The place of the number in the notes of the CSV. The page writes the same sentence. */
const NOTE = (name, x, m, g) => {
  const at = m.indices[g][0],
    l = [...x.t.matchAll(/\d\d:\d\d|\d[\d,]*(?:\.\d+)?/g)];
  return l.findIndex((q) => q.index === at);
};
/** The columns of the daily table, in the order of the page. The head of the page is read against this list. */
const DAILY = [
  'Date',
  'Time',
  'ANS balance(SNS)',
  'ANS balance(PSNS)',
  'Coherence index',
  'CV',
  'Measurement HR',
  'Mean RR',
  'SDNN',
  'rMSSD',
  'MxDMn',
  'pNN50',
  'AMo50',
  'Mode',
  'Total power',
  'HF',
  'LF',
  'VLF'
];
const daily = (x, m, T) => {
  const h = T.find((y) => /#wtHead/.test(y.at))?.box;
  return h && DAILY.join(' | ').startsWith(h) && DAILY[x.col] ? ['l:@' + x.row + '|' + DAILY[x.col]] : NO(x.row);
};
/** The name of the cause after a count of windows. */
const cause = (x, m) =>
  CAUSE[
    x.t
      .slice(m.index + m[0].length)
      .match(/^ with ([a-z ]+?)(?=[,.·]| ·|$)/)?.[1]
      ?.trim()
  ] ?? 'no-such-cause';
/** The start of the 5-min window at the blue line, as the page writes it. */
const lineAt = (T) => T.find((y) => /#pxWin.*b$/.test(y.at) && /^\d\d:\d\d – /.test(y.t))?.t.slice(0, 5);
const windowAt = (f, bus) => (x, m, T) => ['s:#at|' + f + '|' + lineAt(T), 'j:#at|' + (bus ?? f) + '|' + lineAt(T)];
const ONEWIN = 'no export has the frequency result of one window',
  CHART = 'axis of a chart',
  LOG = 'rows of the loaded log';
const DAYX = ['rmssd', 'sdnn', 'lnRMSSD', 'hr', 'dfaAlpha1', 'dfaAlpha2', 'si'];
const LIMIT = 'limit, unit or method',
  NORM = 'norm table or profile field',
  SET = 'setting of the page',
  OLD = 'no export has a name for it',
  PAIR = 'comparison of two files';
const TB = /#tblBody/;

export const rules = [
  // ── the pages of the new look ──
  { at: /#sidebarDataInfo/, t: R('^#N beats ·$'), to: () => rowOf('Beats') },
  { at: /#sidebarDataInfo.*side-val$/, t: R('^#N bpm$'), to: () => rowOf('Heart rate') },
  { at: /#ovNight/, t: /^(\d{4}-\d\d-\d\d)$/, to: ['s:#date', 'j:#date'] },
  { at: /#ovRange/, t: R('^(\\d\\d:\\d\\d) – (\\d\\d:\\d\\d) \\(#N h\\)'), to: s('#clock', '#clockEnd', ['#hours', 'j:#hours']) },
  { at: /#ovRange/, t: R('^#N h$'), to: s(['#hours', 'j:#hours']) },
  { at: /#ovCover/, t: R('^#N % of the time'), to: () => rowOf('Coverage') },
  { at: /#ovDays/, t: R('^#N recordings · (\\d{4}-\\d\\d-\\d\\d) to (\\d{4}-\\d\\d-\\d\\d)$'), to: s('w:crossNight.rowSelection.rowsTrended', '#day|firstT0Ms', '#day|lastT0Ms') },
  { at: /#aOKmsg/, t: /Analyzed (\S+) ·/, skip: 'name of a file' },
  { at: /#aOKmsg/, t: R('· #N beats ·'), to: () => rowOf('Beats') },
  { at: /\.ov-tl$/, skip: 'name of a value' },
  { at: /\.ov-tv$/, when: isNone, t: R('^#N$'), none: OLD },
  { at: /#cmpCard.*\.ov-tv$/, t: R('^#N$'), none: PAIR },
  { at: /\.ov-tv>small$/, t: /(100)/, skip: LIMIT },
  { id: 'tile', at: /\.ov-tv$/, t: R('^#N$'), to: boxed },
  { at: /\.ov-ts$/, box: /^(HF|LF) power/, t: R('middle value of #N windows'), to: s(['nWindows', 'specWindows']) },
  { at: /\.ov-ts$/, t: R('middle value of #N windows'), to: s(['nWindows', 'j:recording.windows']) },
  { at: /\.ov-ts$/, t: R('median of the #N of #N windows'), to: s('rmssdWindows.read', 'rmssdWindows.of') },
  { at: /\.ov-ts$/, t: R('· #N of #N windows left out'), to: s('#refused', '#windows') },
  { at: /\.ov-ts$/, box: /^Corrected beats/, t: R('· #N of #N beats$'), to: s(['nArtifact', 'c:Artifacts#2', 'j:recording.nArtifact'], ['N', 'c:N (beats)', 'j:recording.beats']) },
  { at: /\.ov-ts$/, t: R('LF share #N %'), to: () => rowOf('LF share of LF + HF') },
  { at: /\.ov-ts$/, t: R('whole reading: #N ms ÷ #N ms'), to: s(['sd1', 'c:SD1', 'j:hrv.poincare.sd1'], ['sd2', 'c:SD2', 'j:hrv.poincare.sd2']) },
  { at: /\.ov-ts$/, t: R('[↑↓→] #N(?: ms| bpm| %)? from the last entry'), none: LOG },
  { at: /\.ov-ts$/, skip: LIMIT },
  // the time line
  { at: /#pxtv-rmssd/, t: R('^#N$'), to: windowAt('rmssd') },
  { at: /#pxtv-hr/, t: R('^#N$'), to: windowAt('hr') },
  { at: /#pxtv-sdnn/, t: R('^#N$'), to: windowAt('sdnn') },
  { at: /#pxtv-rep/, t: R('^#N$'), to: windowAt('replacedPct') },
  { at: /#pxtv-lfhf/, t: R('^#N$'), none: ONEWIN },
  { at: /#pxtTag/, skip: 'time at the blue line' },
  { at: /#px(Tl|tBody|tRule)/, skip: CHART },
  { at: /#pxWin.*>b$/, t: /^(\d\d:\d\d) – (\d\d:\d\d)$/, to: (x, m, T, g) => (g === 1 ? ['s:#start|' + m[1]] : ['s:#end|' + m[1]]) },
  { at: /#pxWin.*>b$/, before: 'Beats', t: R('^#N$'), to: windowAt('beats') },
  { at: /#pxWin.*>b$/, before: 'Corrected', t: R('^#N$'), to: windowAt('nReplaced') },
  { at: /#pxWin.*>b$/, before: 'pNN50', t: R('^#N(?: %|$| )'), to: windowAt('pnn', 'pnn50') },
  { at: /#pxWin.*>b$/, before: 'Breathing rate', t: R('^#N(?: /min)?$'), none: ONEWIN },
  { at: /#pxWin.*span$/, skip: 'name of a value' },
  { at: /#pxTime/, skip: LIMIT },
  { at: /#pxNightCards/, not: /svg/, t: /(\d+) (?:ms|minutes)/, skip: 'step of a chart' },
  {
    at: /#pxDay\d.*circle>title$/,
    t: R('^#N(?: ms| bpm)?$'),
    to: (x, m, T) => {
      const d = +x.at.match(/#pxDay(\d)/)[1],
        i = nth(x, T, new RegExp('#pxDay' + d + '.*circle>title$'));
      return ['w:#xday|' + DAYX[d] + '|' + i];
    }
  },
  { at: /#px\w+div>\.px-svg>(text|\.lc-hatch>title)$/, skip: CHART },
  { at: /\.card>\.card-h$|#slGraph/, t: /(5) minutes/, skip: 'step of a chart' },
  { at: /#daysCharts.*card-h$/, skip: 'name of a value' },
  { at: /(#graphWrap|#freqCharts|#qualCharts).*tl-foot>span$/, skip: 'step of a chart' },
  { at: /#pxBeats.*tl-foot$/, t: R('SD1 #N ms and SD2 #N ms'), to: s(['sd1', 'c:SD1', 'j:hrv.poincare.sd1'], ['sd2', 'c:SD2', 'j:hrv.poincare.sd2']) },
  { at: /#pxBeats.*tl-foot$/, skip: 'method of a chart' },
  // the summary
  { at: /#pxSummary.*small$/, skip: LIMIT },
  {
    at: /#pxSummary.*>b$/,
    t: R('^#N(?: ms| %| /min)?$'),
    to: (x) =>
      tile(
        x.before.match(/(rMSSD to SDNN score|Baevsky stress index|Breathing rate|SD1\/SD2|LF\/HF|SDANN|pNN50|SDNN|rMSSD)(?: (?:far )?(?:outside|in range)?,? ?range.*)?$/)?.[1] ??
          'the place ' + x.before
      )
  },
  { at: /#pxSummary.*>p$/, t: R('corrected #N % of the beats'), to: () => rowOf('Corrected beats') },
  { at: /#pxSummary.*>p$/, t: R('^#N of #N windows ha'), to: s('#refused', '#windows') },
  { at: /#pxSummary.*>p$/, t: R('[:,] #N(?= with )', 'g'), when: (x) => /windows ha/.test(x.t), to: (x, m) => ['s:#refused|' + cause(x, m)] },
  { at: /#pxSummary/, skip: LIMIT },
  // the bands and the scores
  { at: /#ansWrap.*span$/, t: R('hold #N(?: ms²)?'), to: () => rowOf('Total power') },
  { at: /#ansWrap.*px-two-l>span>b$/, t: R('^#N$'), to: (x, m, T) => cellOf(['ANS SNS', 'ANS PSNS'][nth(x, T, /px-two-l>span>b$/)] ?? 'score') },
  { at: /#ansWrap.*px-two>div$/, t: R('^#N$'), to: (x, m, T) => ['s:#score|' + nth(x, T, /px-two>div$/)] },
  // the list of the recordings
  { at: /ri-q-px>\.side-val$/, t: R('^#N%$'), to: (x, m, T) => ['s:#rec|' + nth(x, T, /ri-date-px$/) + '|coverage'] },
  { at: /ri-sub-px>\.side-val$/, t: R('^#N bpm$'), to: (x, m, T) => ['s:#rec|' + nth(x, T, /ri-date-px$/) + '|dispHr'] },
  { at: /ri-sub-px>\.side-val$/, t: R('^rMSSD #N$'), to: (x, m, T) => ['s:#rec|' + nth(x, T, /ri-date-px$/) + '|dispRm'] },
  // the notes above the pages
  { at: /#heroWrap/, t: R('Recording kept: #N %'), to: s('#kept') },
  { at: /#heroWrap/, t: R('· #N % of the beats are corrected'), to: () => rowOf('Corrected beats') },
  { at: /#heroWrap.*px-chips/, t: R('· #N readings in #N days'), none: LOG },
  { at: /#heroWrap.*px-chips/, t: R(' #N/14d'), none: LOG },
  { at: /#heroWrap/, skip: LIMIT },
  { at: /#cmpCharts/, t: R('show #N of #N matched'), none: PAIR },
  { at: /#cmpCharts/, skip: 'step of a chart' },
  // ── the words after an export and after a load ──
  { at: /#said/, t: R('export — #N events?'), to: () => ['j:ganglior_events.length'] },
  { at: /#said/, skip: 'words of the page' },
  { at: /#sidebarDataInfo/, t: R('· #N h$'), to: s(['#hours', 'j:#hours']) },
  { at: /#sidebarDataInfo/, t: R('· #N min$'), to: s(['durMin', 'c:Duration', 'l:Duration min', 'j:recording.durationMin']) },
  { at: /#aOKmsg/, t: R('#N rows removed before the analysis \\(#N%\\)'), to: s(['nRemoved', 'j:hrv.time.nRemoved'], '#removedPct') },
  {
    at: /#aOKmsg/,
    t: R('#N artifacts corrected \\(#N%\\)'),
    to: s(['nArtifact', 'c:Artifacts#2', 'j:recording.nArtifact'], ['artifactPct', 'c:Artifacts', 'l:Artifacts %', 'j:recording.artifactPct'])
  },
  { at: /#aOKmsg/, t: R('#N% coverage'), to: () => cellOf('Coverage') },
  // ── the list of the recordings and the cross-night card ──
  { at: /#recSwitcherPx.*sec-label$/, t: R('· #N$'), to: () => ['s:#recs', 'w:recordingCount'] },
  { at: /ri-date-px$/, t: /^(\d{4}-\d\d-\d\d \d\d:\d\d)$/, to: (x, m, T) => ['s:#rec|' + nth(x, T, /ri-date-px$/) + '|#when'] },
  { at: /cn-head-item-px/, t: R(' ([-+]\\d[\\d.]*)σ vs your'), to: (x) => cross(head(x), 'baseline.zLatest') },
  { at: /cn-head-item-px/, t: R('vs your #N-recording baseline'), to: (x) => cross(head(x), 'baseline.window').map((p) => p.replace(/^w:/, 'w:#prior|')) },
  { at: /cn-head-item-px/, t: R('shifted #N'), to: (x) => cross(head(x), 'change.deltaFirstHalfToSecond') },
  { at: /cn-head-item-px/, t: /95% CI excludes 0|beyond ±1σ/, skip: LIMIT },
  { at: /cn-head-item-px/, t: R('#N of #N metrics hold two'), none: 'count of the metrics with two recordings' },
  { at: /cn-table-px/, col: 0, skip: 'name of a metric' },
  { at: /cn-table-px.*td|cn-table-px.*mono$/, col: 2, t: R('^#N$'), to: X('central.mean') },
  { at: /cn-table-px/, col: 2, t: R('^±#N · n #N$'), to: X('central.sd', 'n') },
  { at: /cn-table-px/, col: 3, t: R('^#N%?$'), to: X('central.cv') },
  { at: /cn-table-px/, col: 4, t: R('^#N$'), to: X('trend.slopePerDay') },
  { at: /cn-table-px/, col: 5, t: R('^#N$'), to: X('trend.mannKendall.tau') },
  { at: /cn-table-px/, col: 5, t: R('^p#N$'), to: X('trend.mannKendall.p') },
  { at: /cn-table-px/, col: 7, t: R('^#Nσ?$'), to: X('baseline.zLatest') },
  { at: /#crossNightNotePx/, t: R('^#N overnight recordings?'), to: () => ['w:crossNight.rowSelection.rowsTrended', 'w:crossNight.window.count'] },
  { at: /#crossNightNotePx/, t: R('\\(#N of another length'), to: () => ['s:#left'] },
  { at: /#crossNightNotePx/, t: R('over #N noon-to-noon days'), none: 'count of the noon-to-noon days' },
  // ── the hero ──
  { at: /(ctx-note|#tblBody.*td)$/, t: R('median of the #N of #N windows'), to: s('rmssdWindows.read', 'rmssdWindows.of') },
  { at: /ctx-why$/, t: R('^#N h from (\\d\\d:\\d\\d)$'), to: s(['#hours', '#why|0', 'c:note|Recording|0'], ['#clock', '#why|1', 'c:note|Recording|1']) },
  { at: /ctx-why$/, t: R('^#N min'), to: s(['#why|0', 'c:note|Recording|0', '#spanMin']) },
  { at: /ctx-why$/, t: /min at (\d\d:\d\d)/, to: s(['#clock', '#why|1', 'c:note|Recording|1']) },
  { at: /ctx-note$/, t: R('#N of #N beat pairs'), to: s('diffsPremature', '#pairs') },
  { at: /ctx-note$/, skip: LIMIT },
  // ── the tiles, the bars and the graphs ──
  { id: 'bar', at: /#ansWrap.*bar-v$/, t: R('^#N$'), to: (x, m, T) => cellOf(BARS[nth(x, T, /#ansWrap.*bar-v$/)] ?? 'bar') },
  { at: /gc-sub$/, t: R('^median #N'), to: () => five('rMSSD') },
  { at: /gc-sub$/, t: R('· #N × 5-min windows'), to: s(['nWindows', 'j:recording.windows', 'c:note|Duration|0']) },
  {
    at: /gc-sub$/,
    t: R('· #N of #N × 5-min windows · #N with no values'),
    to: s(['nWindows', 'j:recording.windows', 'c:note|Duration|0'], ['#windows', 'c:note|Duration|1'], ['#refused', 'c:note|Duration|3'])
  },
  { at: /gc-sub$/, t: R('[:,] #N(?= with )', 'g'), to: (x, m) => ['s:#refused|' + cause(x, m)] },
  { at: /gc-sub$/, t: R('· #N too irregular'), to: s('#irregular') },
  { at: /gc-sub$/, skip: 'method of a chart' },
  // ── the result table ──
  { at: TB, col: 1, row: /^Date and time$/, t: /^(\d{4}-\d\d-\d\d \d\d:\d\d)$/, to: s(['datetime', '#when', 'c:DateTime']) },
  {
    at: TB,
    col: 1,
    row: /^Corrected beats$/,
    t: R('^#N \\(#N\\)$'),
    to: s(['artifactPct', 'c:Artifacts', 'l:Artifacts %', 'j:recording.artifactPct'], ['nArtifact', 'c:Artifacts#2', 'j:recording.nArtifact'])
  },
  { id: 'table', at: TB, col: 1, t: R('^#N$'), to: (x) => (x.row === 'Date and time' ? ['s:t0Ms', 'c:DateTime'] : rowOf(x.row)) },
  { at: TB, col: 5, row: /^Recording$/, t: R('^#N h from (\\d\\d:\\d\\d)'), to: note('Recording', ['#hours', '#why|0'], ['#clock', '#why|1']) },
  { at: TB, col: 5, row: /^Recording$/, t: R('^#N min'), to: note('Recording', ['#why|0', '#spanMin']) },
  { at: TB, col: 5, row: /^Recording$/, t: /min at (\d\d:\d\d)/, to: note('Recording', ['#clock', '#why|1']) },
  { at: TB, col: 5, row: /^Duration$/, t: R('^#N × 5-min'), to: note('Duration', ['nWindows', 'j:recording.windows']) },
  { at: TB, col: 5, row: /^Duration$/, t: R('^#N of #N × 5-min windows · #N with no values'), to: note('Duration', ['nWindows', 'j:recording.windows'], '#windows', '#refused') },
  { at: TB, col: 5, row: /^Duration$/, t: R('· #N too irregular'), to: note('Duration', '#irregular') },
  { at: TB, col: 5, row: /^Duration$/, t: R('[:,] #N(?= with )', 'g'), to: (x, m, T, g) => note('Duration', '#refused|' + cause(x, m))(x, m, T, g) },
  { at: TB, col: 5, row: /^Coverage$/, t: R('#N rows removed before the analysis \\(#N%\\)'), to: note('Coverage', ['nRemoved', 'j:hrv.time.nRemoved'], '#removedPct') },
  { at: TB, col: 5, row: /^Baevsky stress index$/, t: R('rep\\. window at #N min'), to: note('Baevsky SI', 'siWindowTMin') },
  { at: TB, col: 5, row: /^VLF power$/, t: R('drawn over #N s'), to: note('VLF Power', ['specSpanSec', 'j:hrv.frequency.spanSec']) },
  { at: TB, col: 5, row: /^LF\/HF$/, t: R('median of #N window'), to: note('LF/HF', ['specWindows', 'j:hrv.frequency.windows']) },
  { at: TB, col: 5, row: /^Triangular index$/, t: R('analysed span #N min'), to: note('Tri Index', 'triIdxSpanMin') },
  { at: TB, col: 5, row: /^Clean signal$/, t: R('\\(#N% corrected'), to: note('Clean signal', ['artifactPct', 'j:recording.artifactPct']) },
  { at: TB, col: 5, row: /^Clean signal$/, t: R('#N% coverage'), to: note('Clean signal', ['coverage', 'j:recording.coveragePct']) },
  { at: TB, col: 5, row: /^Clean signal$/, t: R('the kept part of #N %'), to: s('#kept') },
  { at: TB, col: 5, row: /^Clean signal$/, t: R('the coverage of #N %'), to: () => rowOf('Coverage') },
  { at: TB, col: 5, row: /^Clean signal$/, t: R('#N rows removed before the analysis \\(#N%\\)'), to: note('Clean signal', ['nRemoved', 'j:hrv.time.nRemoved'], '#removedPct') },
  { at: TB, not: /^$/, when: (x) => x.col !== 1, skip: LIMIT },
  // ── the comparison of two files and the daily table ──
  { at: /#cmpCard.*tbody>tr>td$/, col: 1, t: R('^#N$'), to: (x) => (CMP[x.row] ? cellOf(CMP[x.row]) : NO(x.row)) },
  { at: /#cmpCard.*(th|\.cmp-tile-l)$|#cmpCard.*tbody>tr>td$/, when: (x) => x.col === 0 || !/td$/.test(x.at), skip: 'name of a file or of a value' },
  { at: /#cmpCard/, t: /95%? \(bias ±1\.96σ\)|95% \(bias/, skip: LIMIT },
  { at: /#cmpCard/, not: /(th|\.cmp-tile-l)$/, when: (x) => !(/tbody/.test(x.at) && x.col === 0), t: R('#N', 'g'), none: PAIR },
  { at: /#cmpStatus/, t: R('^✅ #N PPI'), none: PAIR },
  { at: /#cmpStatus/, skip: 'name of a file or of a value' },
  { at: /#wtStatus/, t: R('#N row\\(s\\) loaded'), none: 'rows of the loaded log' },
  { at: /#wtHead/, skip: 'name of a column' },
  { at: /#wtBody/, t: /^(📱 WELLTORY export — .*)$/u, skip: 'title of the other source' },
  { id: 'daily', at: /#wtBody/, t: /^(.+)$/, to: daily },
  // ── the profile and the texts around the results ──
  { at: /prof-derived-item$/, t: R('^~?#N'), none: 'computed from the profile' },
  { at: /(dxp-|prof-|pd-group|#profile|#dexProfilePanel)/, skip: NORM },
  { at: /#rawChipName/, skip: 'name or count of the loaded files' },
  { at: /select>option$/, skip: SET },
  { at: /(version-badge|logo-sub|page-sub|\.dxl|privacy-card)/, skip: 'version, license or source' }
];
/** Each field of the bus JSON, the CSV and the daily line against the same field of the summary JSON, and the CSV against the line where both use one name. */
export const pairs = (exp) => {
  const out = [];
  if (!exp.s) return out;
  for (const [name, [f, line, k = 1, bus]] of Object.entries(ROWS)) {
    if (exp.c?.by.has(name)) out.push(['c:' + name, 's:' + f]);
    if (bus) out.push(['j:' + bus, 's:' + f]);
    if (line && line !== 'Health') {
      if (LINE5[line]) {
        out.push(['l:' + line, 's:' + LINE5[line], 1 / k]);
        if (exp.c?.by.has(name)) out.push(['l:' + line, 'c:' + name, 1 / k, 'name differs']);
      } else out.push(['l:' + line, 's:' + f, 1 / k]);
    }
  }
  out.push(
    ['c:Artifacts#2', 's:nArtifact'],
    ['j:recording.nArtifact', 's:nArtifact'],
    ['j:recording.windows', 's:nWindows'],
    ['j:hrv.time.nRemoved', 's:nRemoved'],
    ['j:hrv.time.pairs', 's:pairs'],
    ['j:hrv.time.epochs', 's:nWindows'],
    ['j:hrv.frequency.spanSec', 's:specSpanSec'],
    ['j:hrv.frequency.windows', 's:specWindows'],
    ['j:recording.nReplaced', 's:nReplaced'],
    ['j:recording.replacedPct', 's:replacedPct'],
    ['j:recording.correctedSec', 's:correctedSec'],
    ['j:recording.untimedBeats', 's:untimedBeats'],
    ['j:recording.repairedSec', 's:repairedSec'],
    ['j:recording.repairedMaxSec', 's:repairedMaxSec'],
    ['j:hrv.time.beatsExcluded', 's:beatsExcluded'],
    ['j:summary.artifactPct', 's:artifactPct'],
    ['j:hrv.time.beats', 's:N']
  );
  (exp.j.raw.timeseries?.epochs || []).forEach((e, i) => {
    for (const [a, b] of [
      ['tMin', 'tMin'],
      ['hr', 'hr'],
      ['rmssd', 'rmssd'],
      ['sdnn', 'sdnn'],
      ['pnn50', 'pnn'],
      ['meanRR', 'meanRR'],
      ['measuredSec', 'measuredSec'],
      ['beats', 'beats'],
      ['nReplaced', 'nReplaced'],
      ['replacedPct', 'replacedPct']
    ])
      out.push(['j:timeseries.epochs.' + i + '.' + a, 's:windows.' + i + '.' + b]);
  });
  if (W?.crossNight)
    for (const [i, q] of W.crossNight.series.entries()) {
      const n = W.recordings.findIndex((r) => r.t0Ms === q.t0Ms);
      if (n < 0) {
        out.push(['w:crossNight.series.' + i + '.t0Ms', 's:#no']);
        continue;
      }
      for (const [a, b] of [
        ['rmssd', 'dispRm'],
        ['sdnn', 'dispSd'],
        ['lnRMSSD', 'lnrmssd'],
        ['hr', 'dispHr'],
        ['dfaAlpha1', 'dfa1'],
        ['dfaAlpha2', 'dfa2'],
        ['si', 'si']
      ])
        out.push(['w:crossNight.series.' + i + '.values.' + a, 'w:recordings.' + n + '.' + b]);
    }
  return out;
};
export const reviewExports = (files) => exportsOf({ json: files.json });
export const reviewPairs = () => [];
const KPI = ['hrv.time.rmssd', 'hrv.time.sdnn', 'hrv.time.hr', 'hrv.time.meanRR', 'hrv.poincare.sd1', 'hrv.poincare.sd2', 'hrv.time.pnn50', 'recording.coveragePct'],
  KV = /k-val(>\.prv-abs)?$/;
const j =
  (...ps) =>
  (x, m, T, g) => ['j:' + ps[g - 1]];
export const reviewRules = [
  { id: 'kpi', at: KV, t: R('^#N$'), to: (x, m, T) => [KPI[nth(x, T, KV)] ? 'j:' + KPI[nth(x, T, KV)] : NO('tile')[0]] },
  { at: /k-lab$/, skip: 'name of a value' },
  { at: /prv-sub$/, t: R('· #N min ·'), to: j('recording.durationMin') },
  { at: /prv-sub$/, t: R('^#N beats'), to: j('recording.beats') },
  { at: /prv-imp$/, t: R('^rMSSD #N ms'), to: j('hrv.time.rmssd') },
  { at: /prv-imp$/, t: R('^SDNN #N ms'), to: j('hrv.time.sdnn') },
  { at: /prv-imp$/, t: R('^mean HR #N bpm'), to: j('hrv.time.hr') },
  { at: /prv-imp$/, t: R('^coverage #N%'), to: j('recording.coveragePct') },
  {
    at: /prv-imp>\.prv-abs$/,
    t: R('^#N$'),
    to: (x) => [
      { rMSSD: 'j:hrv.time.rmssd', SDNN: 'j:hrv.time.sdnn', 'mean HR': 'j:hrv.time.hr', coverage: 'j:recording.coveragePct' }[x.before.match(/(rMSSD|SDNN|mean HR|coverage)$/)?.[1]] ?? NO(x.before)[0]
    ]
  },
  { at: /prv-refused$/, t: /^(—)$/, skip: 'dash of a sentence' },
  { at: /(prv-meta|prv-disc)/, t: /(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)/, to: ['j:#provTime'] },
  { at: /(prv-meta|prv-disc)/, skip: 'version of the export' },
  { at: /select>option$/, skip: SET },
  { at: /(dxp-|prof-|pd-group|#profile|#dexProfilePanel)/, skip: NORM },
  { at: /(version-badge|logo-sub|page-sub|\.dxl|privacy-card)/, skip: 'version, license or source' },
  { shown: false, skip: 'empty tile behind the card of the loaded export' }
];
export const META = /(^|\.)(schema|kernel|reserved|lastModifiedMs)(\.|$)|tMs$|EpochMs$|offsetMin$|bytes$/;
export const EXPORTS = { json: 'bus JSON', sum: 'summary JSON', csv: 'summary CSV', line: 'daily line' };
