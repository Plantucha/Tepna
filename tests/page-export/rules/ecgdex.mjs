// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// The table of names of ECGDex: which export field holds each number of the page. Page of origin/main 70f2bde3e8.
import { csvRows, dig, otherRecord } from '../compare.mjs';
const N = '([-−+]?\\d[\\d,]*(?:\\.\\d+)?|[—–])';
const R = (s, f = '') => new RegExp(s.replaceAll('#N', N), f);
/** CSV metric → [JSON field, factor, clash]. The CSV and the page table have one source, `__summaryRows`. */
export const CSV_JSON = {
  Duration: ['recording.durationMin'],
  'Sample rate': ['recording.sampleRateHz'],
  'Beats (NN)': ['recording.beats'],
  Analyzable: ['quality.analyzablePct'],
  Correction: ['quality.correctionRatePct'],
  'Mean SQI': ['quality.meanSQI'],
  'Resting HR': ['personalization.restingHR'],
  'Expected rMSSD': ['personalization.expectedRMSSDForAge'],
  'VO₂max base': ['personalization.vo2maxBase'],
  'VO₂max adj': ['personalization.vo2maxAdjusted'],
  'PVCs (V)': ['morphology.ectopy.pvc'],
  'PACs (S)': ['morphology.ectopy.pac'],
  Couplets: ['morphology.ectopy.couplets'],
  'Ventr. runs ≥3': ['morphology.ectopy.ventricularRunsGE3'],
  Bigeminy: ['morphology.ectopy.bigeminyCycles'],
  'QRS duration': ['morphology.intervals.qrsDur'],
  QT: ['morphology.intervals.qt'],
  'QTc (Bazett)': ['morphology.intervals.qtcBazett'],
  'QTc (Fridericia)': ['morphology.intervals.qtcFridericia'],
  'PR interval': ['morphology.intervals.pr'],
  'ST level': ['morphology.intervals.stLevel'],
  'R amplitude': ['morphology.intervals.rAmplitude'],
  'T amplitude': ['morphology.intervals.tAmplitude'],
  'Mean HR': ['hrv.time.wholeRecordHR'],
  'Mean RR': ['hrv.time.meanRR'],
  'Median RR': ['hrv.time.medianRR'],
  SDNN: ['hrv.time.wholeRecordSDNN'],
  rMSSD: ['hrv.time.wholeRecordRMSSD'],
  pNN50: ['hrv.time.wholeRecordPNN50'],
  NN50: ['hrv.time.nn50'],
  SDANN: ['hrv.time.sdann'],
  'SDNN index': ['hrv.time.sdnnIndex'],
  CV: ['hrv.time.cv'],
  'Min RR': ['hrv.time.minRR'],
  'Max RR': ['hrv.time.maxRR'],
  SD1: ['hrv.poincare.sd1'],
  SD2: ['hrv.poincare.sd2'],
  'Guzik index': ['hrv.poincare.guzikIndex'],
  'Porta index': ['hrv.poincare.portaIndex'],
  'SD1/SD2': ['hrv.poincare.sd1sd2'],
  'Ellipse area': ['hrv.poincare.ellipseArea'],
  'Total power': ['hrv.frequency.totalPower'],
  'HF power': ['hrv.frequency.hf'],
  'LF power': ['hrv.frequency.lf'],
  'VLF power': ['hrv.frequency.vlf'],
  'LF/HF': ['hrv.frequency.lfhf'],
  'HF nu': ['hrv.frequency.hfnu'],
  'LF nu': ['hrv.frequency.lfnu'],
  'Resp rate': ['hrv.frequency.respRate'],
  'ln(rMSSD)': ['hrv.time.lnRMSSD'],
  'Tri index': ['hrv.time.triangularIndex'],
  TINN: ['hrv.time.tinn'],
  'DFA α1': ['hrv.nonlinear.dfaAlpha1'],
  'DFA α2': ['hrv.nonlinear.dfaAlpha2'],
  SampEn: ['hrv.nonlinear.sampleEntropy'],
  'SymDyn 0V': ['hrv.nonlinear.symbolicDynamics.symDyn0V'],
  'SymDyn 1V': ['hrv.nonlinear.symbolicDynamics.symDyn1V'],
  'SymDyn 2LV': ['hrv.nonlinear.symbolicDynamics.symDyn2LV'],
  'SymDyn 2UV': ['hrv.nonlinear.symbolicDynamics.symDyn2UV'],
  'MSE CI': ['hrv.nonlinear.mse.mseCI'],
  'Decel cap': ['hrv.nonlinear.decelCapacity'],
  'Accel cap': ['hrv.nonlinear.accelCapacity'],
  PIP: ['hrv.nonlinear.fragmentationPIP'],
  'CVHR index': ['apnea.cvhrIndex'],
  'CVHR events': ['apnea.cvhrEvents'],
  'Total sleep': ['sleep.totalSleepMin'],
  NREM: ['sleep.stageMinutes.NREM'],
  REM: ['sleep.stageMinutes.REM'],
  'bσ(ln RMSSD)': ['hrvStability.sigma_lnRMSSD_slope'],
  'bs²(ln RMSSD)': ['hrvStability.var_lnRMSSD_slope'],
  'Surge escalation': ['apnea.surgeEscalationPct'],
  'RSA efficiency': ['cardiorespiratory.rsaEfficiencyRatio'],
  'RSA amplitude': ['cardiorespiratory.rsaAmplitudeBpm'],
  'CRC PLV': ['cardiorespiratory.crcPLV'],
  'Windows above chance': ['cardiorespiratory.crcShareAbove', 100, 3],
  'EDR resp rate': ['cardiorespiratory.edrRespRate']
};
/** HRVDex CSV column → JSON field. */
export const HRV_JSON = {
  'Measurement HR': 'hrv.time.wholeRecordHR',
  'Mean RR': 'hrv.time.meanRR',
  SDNN: 'hrv.time.wholeRecordSDNN',
  rMSSD: 'hrv.time.wholeRecordRMSSD',
  pNN50: 'hrv.time.wholeRecordPNN50',
  AMo50: 'hrv.time.amo50',
  Mode: 'hrv.time.mode',
  'Total power': 'hrv.frequency.totalPower',
  HF: 'hrv.frequency.hf',
  LF: 'hrv.frequency.lf',
  VLF: 'hrv.frequency.vlf',
  MxDMn: 'hrv.time.mxDMn'
};
/** One plain name with two numbers: the CSV name and the JSON field of the same name. */
export const CLASH = [
  ['c:SDNN', 'j:hrv.time.sdnn', 1, true],
  ['c:rMSSD', 'j:hrv.time.rmssd', 1, true],
  ['c:pNN50', 'j:hrv.time.pnn50', 1, true],
  ['c:Mean HR', 'j:hrv.time.hr', 1, true]
];

/** The header of an EDF file: start (the second), minutes of the records, samples per second of the first signal. */
export function edfHead(t) {
  const at = (i, n) => t.slice(i, i + n).trim(),
    ns = +at(252, 4),
    [d, mo, y] = at(168, 8).split('.').map(Number),
    [h, mi, s] = at(176, 8).split('.').map(Number),
    dur = +at(244, 8);
  return { records: +at(236, 8), startS: Date.UTC(2000 + y, mo - 1, d, h, mi, s) / 1000, min: (+at(236, 8) * dur) / 60, fs: +at(256 + 216 * ns, 8) / dur };
}
/** A value from several exported parts. One absent part gives null: null + null is 0 in JavaScript, and no export holds that 0. */
export const whole = (f, ...parts) => (parts.some((p) => p == null) ? null : f(...parts));
/** The exports of one state as readers. `files` holds the text of each saved file. `sel` picks the recording in a series file. */
export function exportsOf(files, sel = 0) {
  const top = JSON.parse(files.json),
    list = Array.isArray(top) ? top : top.recordings || [top],
    j = list[sel],
    X = top.crossNight?.metrics || {};
  const nightDate = (ms) => new Date(Math.floor((ms - 432e5) / 864e5) * 864e5).toISOString().slice(0, 10),
    T = (n) => list.map((r) => dig(r, n)).filter((v) => v != null);
  const c = csvRows(files.csv),
    head = c[0],
    byName = new Map(c.slice(1).map((r) => [r[0], r]));
  const h = files.hrv ? csvRows(files.hrv) : null;
  const rr = files.rr
      ? files.rr
          .trim()
          .split('\n')
          .slice(1)
          .map((l) => +l.split(';')[1])
      : null,
    hj = files.hypJ ? JSON.parse(files.hypJ) : null,
    hc = files.hypC ? csvRows(files.hypC) : null;
  const st = (n) => (hj.stages.filter((x) => x === n).length * hj.epochSec) / 60;
  const ev = j.ganglior_events || [];
  const special = {
    epochs: () => (j.timeseries?.epochs || []).length,
    /* A window with too many unread seconds has no rate, and a partly read window names its seconds. */
    epochsRate: () => (j.timeseries?.epochs || []).filter((e) => e.hr != null).length,
    epochsNoRate: () => (j.timeseries?.epochs || []).filter((e) => e.hrReason).length,
    epochsPartRate: () => (j.timeseries?.epochs || []).filter((e) => e.hr != null && e.hrReadSec != null).length,
    /* The page cuts the share of the recording behind the whole-record mean to a whole percent, and does not round it. */
    cover: () => {
      const v = j.hrv?.time?.wholeRecordHRReadShare;
      return v == null ? undefined : Math.floor(v * 100 + 1e-9);
    },
    'events.length': () => ev.length,
    beatsFound: () => j.quality?.mainWave?.nBeats,
    'trend.length': () => (j.morphology?.qtcTrend || []).length,
    loaSpan: () => {
      const l = j.acc?.edrAgreement?.limitsOfAgreement;
      return l ? l[1] - l[0] : undefined;
    },
    'pvcpac%': () => {
      const e = j.morphology?.ectopy;
      return e ? whole((v, s) => v + s, e.pvcBurdenPct, e.pacBurdenPct) : undefined;
    }
  };
  const E5 = j.timeseries?.epochs || [],
    T0 = j.recording?.startEpochMs,
    hh = (ms, n) => new Date(ms).toISOString().slice(11, 11 + n);
  const keyed = {
    ev: (t, imp, f) => {
      const e = ev.find((e) => e.t === t && e.impulse === imp);
      return e && (f in e ? e[f] : e.meta?.[f]);
    },
    more: (n) => ev.length - n,
    xnWith: () => Object.values(X).filter((m) => m.baseline?.zLatest != null || m.n >= 2).length,
    xnAll: () => Object.keys(X).length,
    prior: () => list.length - 1,
    evn: (re) => ev.filter((e) => new RegExp(re).test(e.impulse)).length,
    ep: (t, f) => {
      const e = E5.find((e) => {
        const d = (Date.parse('1970-01-01T' + t + 'Z') - (e.tMs % 864e5) + 864e5) % 864e5;
        return d < 3e5;
      });
      return e && e[f];
    },
    epm: (t, f) => {
      const e = E5.find((e) => hh(e.tMs, 5) === t);
      return e && (f === 'hhmm' ? t : e[f]);
    },
    agree: () => {
      const c = j.acc?.sleepStageConsensus;
      return c ? c.epochsVoted - c.conflicts : undefined;
    },
    conf: (t) => ((j.acc?.sleepStageConsensus?.conflictEpochs || []).some((c) => hh(T0 + c.tMin * 6e4, 5) === t) ? t : undefined),
    qtc: (w) => {
      const q = (j.morphology?.qtcTrend || []).filter((x) => x.qtc != null && !x.unstable).map((x) => x.qtc);
      return q.length ? Math[w](...q) : null;
    },
    clock: (w, n) => hh(w === 'start' ? T0 : T0 + j.quality.fileSpanMin * 6e4, +n),
    date: () => new Date(T0).toISOString().slice(0, 10),
    startS: () => Math.floor(T0 / 1000),
    leftOut: () => (rr ? j.recording.beats - rr.length : undefined),
    burden: (k) => j.morphology?.ectopy?.[k],
    normal: () => {
      const e = j.morphology?.ectopy;
      return e ? whole((a, v, s) => a - v - s, e.beatsAssessed, e.pvc, e.pac) : undefined;
    },
    normalPct: () => {
      const e = j.morphology?.ectopy;
      return e ? whole((v, s) => 100 - v - s, e.pvcBurdenPct, e.pacBurdenPct) : undefined;
    },
    ect: () => {
      const e = j.morphology?.ectopy;
      return e ? whole((v, s) => v + s, e.pvc, e.pac) : undefined;
    }
  };
  Object.assign(keyed, {
    nightStart: (d) => {
      const r = list.find((r) => nightDate(r.recording.startEpochMs) === d);
      return r && hh(r.recording.startEpochMs, 5);
    },
    night: (d, p) => {
      const r = list.find((r) => nightDate(r.recording.startEpochMs) === d);
      return r && (p === 'date' ? d : dig(r, p));
    },
    rec: (i, p) => dig(list[+i], p),
    recDate: (i) => {
      const r = list[+i];
      return r && new Date(r.recording.startEpochMs).toISOString().slice(0, 16).replace('T', ' ');
    },
    xn: (m, p) => dig(X[m] || {}, p),
    nights: (w) => {
      const v = T(w.split('@')[1]);
      const f = w.split('@')[0];
      return f === 'n' ? v.length : f === 'sum' ? v.reduce((a, b) => a + b, 0) : Math[f](...v);
    },
    edge: (w) => nightDate((w === 'first' ? list[0] : list.at(-1)).recording.startEpochMs),
    pct: (k) => {
      const m = j.sleep?.stageMinutes,
        t = j.sleep?.totalSleepMin;
      return m && t ? (100 * m[k]) / t : null;
    }
  });
  const sp = (k) => {
    const [n, ...a] = k.split('|');
    return special[n] ? special[n]() : keyed[n](...a);
  };
  return {
    j: { get: (k) => (k[0] === '#' ? sp(k.slice(1)) : dig(j, k)), raw: j },
    c: {
      get: (k) => {
        const real = c.slice(1).filter((r) => !r.includes('(section)'));
        if (k === '#rows') return real.length;
        if (k === '#empty') return real.filter((r) => (r[head.indexOf('Value')] ?? '') === '').length;
        const [m, col = 'Value'] = k.split('@');
        const r = byName.get(m);
        return r ? (r[head.indexOf(col)] ?? '') : undefined;
      },
      names: [...byName.keys()]
    },
    ...(h
      ? {
          h: {
            get: (k) => {
              if (k === '#rows') return h.length - 1;
              const n = h[0].indexOf(k);
              return n < 0 || !h[sel + 1] ? undefined : h[sel + 1][n];
            }
          }
        }
      : {}),
    ...(files.edf ? { e: { get: (k) => edfHead(files.edf)[k] } } : {}),
    ...(rr ? { r: { get: (k) => (k === 'n' ? rr.length : rr.reduce((a, b) => a + b, 0) / rr.length) } } : {}),
    ...(hj
      ? {
          y: {
            get: (k) =>
              k === 'startMs'
                ? hj.startMs
                : k === 'epochs'
                  ? hj.stages.length
                  : k === 'scored'
                    ? hj.stages.filter((x) => x != null).length
                    : k === 'unscored'
                      ? hj.stages.filter((x) => x == null).length
                      : k === 'sleep'
                        ? st('Light') + st('Deep') + st('REM')
                        : k === 'NREM'
                          ? st('Light') + st('Deep')
                          : st(k)
          }
        }
      : {}),
    ...(hc
      ? {
          z: {
            get: (k) => {
              const n = hc[0].indexOf(k);
              return n < 0 ? undefined : hc[1][n];
            }
          }
        }
      : {})
  };
}
export const pairs = (exp) => [
  ...Object.entries(CSV_JSON)
    .filter(([m]) => exp.c.get(m) !== undefined)
    .map(([m, [p, f = 1, d]]) => ['c:' + m, 'j:' + p, f, undefined, d]),
  ...(exp.h ? Object.entries(HRV_JSON).map(([m, p]) => ['h:' + m, 'j:' + p]) : []),
  ...(exp.r
    ? [
        ['c:Beats (NN)', 'r:n'],
        /* The RR file holds each interval. With unread seconds the whole-record mean leaves some of them out. */
        ...(exp.j.get('hrv.time.wholeRecordHRReadShare') == null ? [['c:Mean RR', 'r:mean']] : [])
      ]
    : []),
  ...(exp.y
    ? [
        ['c:Total sleep', 'y:sleep'],
        ['c:REM', 'y:REM'],
        ['c:NREM', 'y:NREM'],
        ['j:sleep.stageMinutes.Wake', 'y:Wake'],
        ['j:sleep.stageMinutes.Light', 'y:Light'],
        ['j:sleep.stageMinutes.Deep', 'y:Deep'],
        ['j:recording.startEpochMs', 'y:startMs']
      ]
    : []),
  ...(exp.e
    ? [
        ['j:#startS', 'e:startS'],
        ['j:quality.activeMin', 'e:min'],
        ['c:Sample rate', 'e:fs']
      ]
    : []),
  ...(exp.z
    ? [
        ['z:Time in Wake', 'y:Wake'],
        ['z:Time in REM', 'y:REM'],
        ['z:Time in Light', 'y:Light'],
        ['z:Time in Deep', 'y:Deep']
      ]
    : []),
  ...CLASH
];

const both = (m) => {
  const e = CSV_JSON[m];
  return e ? ['j:' + e[0] + (e[1] ? '*' + e[1] + '~' + e[2] : ''), 'c:' + m] : ['c:' + m];
};
const VAL = R('^#N(?: ?(?:%|ms|bpm|µV|br/min))?$');
const tile = (at, box, to, extra) => ({ at, box, t: VAL, to: [to], ...extra });

// ── names of the nights page ──
const NCF = {
  'Heart rate': 'hrv.time.hr',
  rMSSD: 'hrv.time.rmssd',
  SDNN: 'hrv.time.sdnn',
  'DFA α1': 'hrv.nonlinear.dfaAlpha1',
  'Sleep, estimated': 'sleep.totalSleepMin',
  'REM, estimated': 'sleep.stageMinutes.REM',
  'Awake, estimated': 'sleep.stageMinutes.Wake',
  'Breathing rate': 'hrv.frequency.respRate',
  'Surges per hour': 'apnea.cvhrIndex',
  'Phase lock': 'cardiorespiratory.crcPLV',
  'Usable signal': 'quality.analyzablePct',
  'Beat coverage': 'quality.coveragePct',
  'Corrected beats': 'quality.correctionRatePct'
};
const XN = { rMSSD: 'rmssd', SDNN: 'sdnn', 'ln rMSSD': 'lnRMSSD', 'Mean HR': 'hr', 'DFA α1': 'dfaAlpha1', QTc: 'qtc', 'CVHR index': 'cvhrIndex', 'Decel. capacity': 'decelCapacity' };
const XNF = {
  rMSSD: NCF.rMSSD,
  SDNN: NCF.SDNN,
  'ln rMSSD': 'hrv.time.lnRMSSD',
  'Mean HR': NCF['Heart rate'],
  'DFA α1': NCF['DFA α1'],
  QTc: 'morphology.intervals.qtcBazett',
  'CVHR index': 'apnea.cvhrIndex',
  'Decel. capacity': 'hrv.nonlinear.decelCapacity'
};
const ncName = (x) => x.box.split(' | ').find((s) => NCF[s]),
  NC = new RegExp('(^|\\| )(' + Object.keys(NCF).join('|') + ')( \\||$)');
const ncTo = (x, m, T, g) => (g === 1 ? ['j:#night|' + m[1] + '|date'] : ['j:#night|' + m[1] + '|' + NCF[ncName(x)]]);
const lastDate = (x, T) => (T[T.indexOf(x) + 1]?.t.match(/^on (\S+)$/) || [])[1];
const recNo = (x, T) => {
  const boxes = [...new Set(T.filter((y) => /ri-date/.test(y.at)).map((y) => y.box))];
  return boxes.indexOf(x.box);
};
export const rules = [
  // ── the summary of the night, and the pages of the signal and the comparisons (page of 70f2bde3e8) ──
  { at: /#nightSummary/, t: R('^#N % of the beat span'), to: [both('Analyzable')] },
  { at: /#nightSummary/, t: R('one gap of #N min'), to: ['j:quality.gapMin'] },
  { at: /#nightSummary/, t: R('It has #N gaps, #N min in all'), to: ['j:quality.gaps', 'j:quality.gapMin'] },
  { at: /#nightSummary/, t: /longer than (\d+) s/, skip: 'limit' },
  {
    at: /#nightSummary/,
    t: R('^Heart rate is #N bpm(?:, the median of #N five-minute windows?)?\\. rMSSD is #N ms(?:, the median of #N five-minute windows?)?\\.(?: Each one is the median of #N five-minute windows?)?'),
    to: ['j:hrv.time.hr', 'j:#epochsRate', 'j:hrv.time.rmssd', 'j:recording.epochs5min', 'j:#epochsRate']
  },
  { at: /#nightSummary/, t: R('only #N% of the record is analyzable'), to: [both('Analyzable')] },
  { at: /#nightSummary/, t: /limit (\d+)%/, skip: 'limit' },
  {
    at: /#nightSummary/,
    t: R('marked #N PACs? and #N PVCs? in #N assessed beats(?:, and #N more)?'),
    to: [both('PACs (S)'), both('PVCs (V)'), 'j:morphology.ectopy.beatsAssessed', 'j:morphology.ectopy.beatsUnassessed']
  },
  { at: /#nightSummary/, t: R('marked #N % of the analysed time, over #N windows? of (?:\\d+) beats'), to: ['j:morphology.afScreen.flaggedTimePct', 'j:morphology.afScreen.windows'] },
  { at: /#nightSummary/, t: /(?:no stretch held|windows? of) (\d+) beats/, skip: 'length of a window' },
  { at: /#klopytatBody.*q-val$/, box: /PVCs/, t: R('^#N$'), to: ['j:morphology.klopytat.pvc'] },
  { at: /#klopytatBody.*q-val$/, box: /Beats answered/, t: R('^#N$'), to: ['j:morphology.klopytat.beatsAnswered'] },
  { at: /#klopytatBody.*q-sub$/, t: R('^#N% of its beats · the PVC card counts #N'), to: ['j:morphology.klopytat.pvcBurdenPct', both('PVCs (V)')] },
  { at: /#klopytatBody.*q-sub$/, t: R('^#N refused'), to: ['j:morphology.klopytat.beatsRefused'] },
  { at: /#hvFreqBody.*(fq-[xyk]|span)$/, skip: 'scale of a chart' },
  { at: /#hvFreqBody/, t: R('^#N of #N minutes have a column'), none: 'count of the columns of a picture' },
  { at: /#sidebarDataInfo/, t: R('^#N beats used for HRV ·$'), to: ['j:recording.beats'] },
  { at: /#sidebarDataInfo.*side-val/, t: R('^#N bpm$'), to: [both('Mean HR')] },
  { at: /#sidebarDataInfo/, t: R('\\(Covers #N % of the recording'), to: ['j:#cover'] },
  { at: /#said>\.rr/, t: R('exported: #N intervals\\. Left out: #N '), to: ['r:n', 'j:#leftOut'] },
  { at: /#nightSummary/, t: R('None of the #N beats'), to: ['j:#beatsFound'] },
  { at: /#nightSummary/, t: R('^The breathing rate is #N per minute'), to: [both('Resp rate')] },
  {
    at: /#nightSummary/,
    t: /consistent with (\d+ h \d+ min|\d+ min) of sleep and (\d+ h \d+ min|\d+ min) awake(?:\. For (\d+) min there is no estimate)?/,
    to: ['j:sleep.totalSleepMin', 'j:sleep.stageMinutes.Wake', 'j:sleep.unstagedMin']
  },
  { at: /#nightSummary/, t: R('strap.s own beat times differs by #N %'), none: 'comparison with the RR file' },
  { at: /#hvSpecBody.*hv-p$/, t: R('^The curve is the median of #N five-minute'), to: ['j:recording.epochs5min'] },
  { at: /#hvSpecBody.*hv-spec>\.p$/, t: R('^#N Hz$'), none: 'frequency of the highest point of a band' },
  { at: /#hvSpecBody/, skip: 'scale of a chart' },
  tile(/#qlTiles.*ov-tv/, /^Usable/, both('Analyzable')),
  tile(/#qlTiles.*ov-tv/, /^Signal present/, ['j:quality.coveragePct']),
  tile(/#qlTiles.*ov-tv/, /^Mean beat score/, both('Mean SQI')),
  tile(/#qlTiles.*ov-tv/, /^Beats found/, ['j:#beatsFound']),
  tile(/#qlTiles.*ov-tv/, /^Corrected/, both('Correction')),
  { at: /#qlTiles/, t: R('^clean beats #N %'), to: ['j:quality.cleanBeatPct'] },
  { at: /#qlTiles/, t: R('^#N of #N min(?: · #N gaps?)?'), to: ['j:quality.activeMin', 'j:quality.spanMin', 'j:quality.gaps'] },
  { at: /#qlTiles/, t: R('^#N intervals used for HRV'), to: ['j:recording.beats'] },
  { at: /#qlTiles/, t: R('^#N replaced'), to: ['j:quality.beatsCorrected'] },
  { at: /#qlTiles/, t: /^from 0 to 1|0 to 1$/, skip: 'scale' },
  { at: /#qlTiles/, box: /^Left out/, t: /^(.+)$/, none: 'time that the heart rate leaves out' },
  { at: /#qlTiles/, t: R('^of #N five-minute windows'), none: 'count of all windows' },
  tile(/#qlTiles.*ov-tv/, /^Beats not assessed/, ['j:morphology.ectopy.beatsUnassessed']),
  tile(/#qlTiles.*ov-tv/, /^Windows used/, ['j:recording.epochs5min']),
  { at: /#qlTiles/, box: /^Flat signal/, t: /^(.+)$/, none: 'total time with a flat trace' },
  { at: /#qlTiles/, box: /^Sleep estimate, own confidence/, t: /^(.+)$/, none: 'mean confidence of the sleep estimate' },
  { at: /lChartsdiv.*title$/, box: /^Where the signal/, t: /^(\d\d:\d\d): ([\d.]+)$/, to: (x, m, T, g) => ['j:#epm|' + m[1] + '|' + (g === 1 ? 'hhmm' : 'sqi')] },
  { at: /(lCharts|hrDiff)div.*title$/, t: /^\d\d:\d\d(?=: )/, skip: 'place on a time axis' },
  { at: /lChartsdiv.*title$/, box: /^Where the signal/, t: /: (\d.*)$/, none: 'time that the heart rate leaves out' },
  { at: /lChartsdiv.*title$/, box: /^Corrected/, t: R(': #N corrected'), none: 'corrected intervals of one window' },
  { at: /lChartsdiv.*title$/, box: /^Sleep estimate/, t: R(': #N$'), none: 'confidence of the stage network' },
  { at: /#hrDiffdiv.*title$/, t: R(': #N bpm$'), none: 'comparison with the HR file' },
  { at: /lChartsdiv.*ck-row>b$/, box: /^Beats in each/, t: R('^#N$'), none: 'beats in each band of the score' },
  { at: /lChartsdiv.*ck-row>b$/, box: /^What the beat/, t: R('^#N$'), none: 'mean of each part of the score' },
  { at: /lChartsdiv.*ck-row>b$/, box: /^Left out/, t: /^(.+)$/, none: 'time that the heart rate leaves out' },
  { at: /(lCharts|hrDiff)div/, skip: 'scale, limit or name in a chart' },
  { at: /#ckTiles/, box: /^Heart rate diff/, t: R('^#N$|largest #N|^#N of #N s'), none: 'comparison with the HR file' },
  { at: /#ckTiles/, box: /^Intervals used/, t: R('^#N$|gave #N after'), none: 'comparison with the RR file' },
  { at: /#ckTiles.*ov-tv/, box: /^Breathing diff/, t: R('^#N$'), to: ['j:acc.edrAgreement.meanDelta'] },
  { at: /#ckTiles/, box: /^Breathing diff/, t: R(', #N windows'), to: ['j:acc.edrAgreement.pairedEpochs'] },
  { at: /#ckTiles.*ov-tv/, box: /^Sleep against/, t: R('^#N$'), to: ['j:acc.sleepStageConsensus.consensusRatePct'] },
  { at: /#ckTiles/, box: /^Sleep against/, t: R('agree in #N of #N'), to: ['j:#agree', 'j:acc.sleepStageConsensus.epochsVoted'] },
  { at: /#ckTiles/, t: /^([—–])$/, none: 'dash of a tile' },
  { at: /#accAgreementCard.*ba-x$/, skip: 'scale of a chart' },
  // ── All Numbers: the summary CSV is a print of these rows ──
  { id: 'table', at: /#tblBody/, col: 1, t: /^(.+)$/, to: (x) => both(x.row) },
  { id: 'table-note', at: /#tblBody/, col: 5, t: /^(.+)$/, to: (x) => ['c:' + x.row + '@Notes'] },
  // ── results inside a note, a small text or a picture. They read first, so no skip with a pattern takes them ──
  ...[
    ['PR', 'PR interval'],
    ['QRS', 'QRS duration'],
    ['QT', 'QT']
  ].map(([a, m]) => ({ at: /#medianBeatBody.*text$/, t: R('^' + a + ' #N ms$'), to: [both(m)] })),
  { at: /#btNight/, t: R('tile counts #N'), to: ['j:hrv.time.longRRCount'] },
  { t: R('^#N run\\(s\\) ≥3'), to: [both('Ventr. runs ≥3')] },
  { at: /nt-scroll>.*th>/, t: /^(\d{4}-\d\d-\d\d)$/, to: (x, m) => ['j:#night|' + m[1] + '|date'] },
  { at: /nt-scroll>.*td$/, col: 1, t: /^(\d\d:\d\d)$/, to: (x) => ['j:#nightStart|' + x.row] },
  { at: /nt-scroll>.*td$/, col: 2, t: /^(.+)$/, to: (x) => ['j:#night|' + x.row + '|recording.durationMin'] },
  { at: /nt-scroll>.*td$/, t: /^(.+)$/, to: (x) => ['j:#night|' + x.row + '|' + Object.values(NCF)[x.col - 3]] },
  { at: /nt-grid>.*text$/, t: /^(\d{4}-\d\d-\d\d)$/, to: (x, m) => ['j:#night|' + m[1] + '|date'] },
  { at: /cn-head-item/, t: R('^#N of #N metrics hold'), to: ['j:#xnWith', 'j:#xnAll'] },
  { at: /cn-head-item/, t: R('vs your #N-recording baseline'), to: ['j:#prior'] },
  { at: /#crossNightNote/, t: R('^#N recordings'), to: ['j:#nights|n@recording.startEpochMs'] },
  { at: /#nbCount/, t: R('^#N of #N rows(?: · #N with no value)?'), to: ['c:#rows', 'c:#rows', 'c:#empty'] },
  { at: /#acc(Body|AgreementCard).*(q-note|how|b)$/, t: R('^\\(?#N … #N$'), to: ['j:acc.edrAgreement.limitsOfAgreement.0', 'j:acc.edrAgreement.limitsOfAgreement.1'] },
  { at: /#acc(Body|AgreementCard)/, t: R('br/min \\(#N … #N\\)'), to: ['j:acc.edrAgreement.limitsOfAgreement.0', 'j:acc.edrAgreement.limitsOfAgreement.1'] },
  { at: /#accBody/, t: R('\\(bias #N\\)'), to: ['j:acc.edrAgreement.meanDelta'] },
  { at: /#accBody.*how>b$/, t: R('^#N%$'), to: ['j:acc.edrAgreement.disagreementRatePct'] },
  { at: /#accBody.*how>b$/, t: R('^#N$'), to: ['j:acc.edrAgreement.pairedEpochs'] },
  { at: /#accBody/, t: R('two rates above differ by #N br/min'), none: 'difference from the second breathing rate' },
  { at: /#accAgreementCard.*q-note>b$/, t: R('^#N$'), to: ['j:#loaSpan'] },
  { at: /#accAgreementCard.*text$/, t: /^([-+]\d+\.\d+)$/, to: (x, m) => ['j:acc.edrAgreement.limitsOfAgreement.' + (m[1][0] === '-' ? 0 : 1)] },
  {
    at: /#hypnoBody/,
    t: R('^· ?#N of #N epochs scored(?: · #N not scored)?|^#N of #N epochs scored(?: · #N not scored)?'),
    to: ['y:scored', 'y:epochs', 'y:unscored', 'y:scored', 'y:epochs', 'y:unscored']
  },
  { at: /gang-more/, t: R('^\\+ #N more in'), to: (x, m, T) => ['j:#more|' + T.filter((y) => /gang-ev>\.ge-t$/.test(y.at)).length] },
  { at: /gangBody.*code/, t: /"t":"(\d\d:\d\d:\d\d)".*"conf":([\d.]+)/, to: (x, m, T, g) => ['j:#ev|' + m[1] + '|' + x.t.match(/"impulse":"(\w+)"/)[1] + '|' + (g === 1 ? 't' : 'conf')] },
  {
    at: /ctx-conf/,
    t: R('only #N% beat coverage across a #N-min span \\(#N gaps?, #N min off-body\\).*?reflect the #N min'),
    to: ['coveragePct', 'spanMin', 'gaps', 'gapMin', 'activeMin'].map((k) => 'j:quality.' + k)
  },
  {
    at: /#qualityCard/,
    t: R('beats span #N min but only #N min is continuously covered — #N min of off-body / dropout across #N gaps?'),
    to: ['spanMin', 'activeMin', 'gapMin', 'gaps'].map((k) => 'j:quality.' + k)
  },
  {
    at: /#qualityCard/,
    t: R('the file runs #N min and #N min of it carries beats \\(#N%\\) — #N min at the edges'),
    to: ['fileSpanMin', 'activeMin', 'fileCoveragePct', 'uncoveredEdgeMin'].map((k) => 'j:quality.' + k)
  },
  { t: R('median over #N scored 5-min windows'), to: ['j:recording.epochs5min'] },
  { t: R('#N refused(?: \\([a-z-]+ #N\\))?$'), none: 'count of refused windows' },
  { at: /#nightNotes.*a$/, t: R('^#N(?=-minute windows? left out)'), skip: 'length of a window' },
  { t: R('longest unbroken stretch holds #N intervals'), none: 'longest unbroken stretch of beats' },
  { at: /#morphIntervals/, t: R('no value in #N: #N ×'), none: 'QT window with no value, and the JSON leaves the window out' },
  { t: R('[Aa]pp estimate ~#N ms(?: ·|$)'), to: ['j:personalization.expectedRMSSDForAge'] },
  { t: R('^app estimate ~#N bpm$'), to: ['j:personalization.expectedRestHRForAge'] },
  { t: R('profile \\(age #N\\)'), to: ['j:personalization.profile.age'] },
  { at: /#tblBody|#morphIntervals/, t: R('(?:lead|resolved)(?: at)? ?@?#N Hz'), to: ['j:recording.sampleRateHz'] },
  { at: /prof-sublabel/, t: R('detected #N bpm'), idle: 'no scene loads a held recording after one with its own resting rate', to: ['j:personalization.restingHR'] },
  { at: /prof-sublabel/, t: R('detected #N \\('), to: ['j:personalization.vo2maxAdjusted'] },
  { at: /prof-sublabel/, t: R('^⛰ #N m ·'), to: ['j:personalization.profile.elevationM'] },
  { at: /typing|#ectopyBody.*how/, t: R('filtered beat \\(median #N ms'), to: ['j:morphology.ectopy.typingLobeWidthMs'] },
  { at: /#valBody.*how/, t: R('^#N beats corrected.*went from #N to #N ms'), none: 'comparison with the RR file' },
  { at: /#hrBody.*how/, t: R('window of #N s.*window holds #N s of ECG and #N s of device'), none: 'comparison with the HR file' },
  { t: R('residual spread #N ms'), none: 'spread of the clock residual' },
  {
    at: /sq-(foot|sc)/,
    t: R('^#N listed · #N read · #N not-read · #N absent · #N not-applicable|^#N absent · #N not-read|^(?:absent|not-read|not-applicable|read) × #N$'),
    none: 'count of side files'
  },
  { at: /#sqTableCard.*mini-sub/, t: R('· #N channels?(?: · #N channels? hold)?'), none: 'count of channels' },
  { at: /#ovBeat.*ov-step/, t: R('^\\d+ / #N$'), to: ['j:#beatsFound'] },
  { at: /#ovBeat.*ov-row>b/, t: /^([\d.]+)(?: ms)?$/, none: 'one beat of the picture' },
  { at: /#aOKmsg|#said/, t: R('#N session rows?'), to: ['h:#rows'] },
  { at: /#said>\.json/, t: R('Exported #N recordings|\\(#N epoch records'), to: ['j:#nights|n@recording.startEpochMs', 'j:#epochs'] },
  { at: /#said>\.edf/, t: R('#N one-second records'), to: ['e:records'] },
  { at: /#said>\.edf/, t: R('in #N run\\(s\\); #N samples with no clock or no value and #N tail samples'), none: 'counts of the EDF message' },
  { at: /#said/, t: /v2\.0/, skip: 'version' },
  // ── no result: scales, controls, methods, sources ──
  {
    at: /lc-(x|clock)|#tlRule|#slRule|\.bt-x|\.tl-tools|\.tl-y|select>option|#scopeGridNote|\.ov-cap$|\.cite$|#hvCites|\.dxp-matrix|\.dxp-srcs|\.dxp-casc|\.pdi-formula|\.pd-norm/,
    skip: 'scale, control or source'
  },
  { at: /svg>text$|\.hv-one>text$|\.hv-hist>text$|\.bt-dots>text$|(#hrBody|#hypnoBody|#accBody|#cvhrBody|#crcBody).*>text$/, skip: 'scale of a chart' },
  {
    at: /\.logo-sub|\.version-badge|\.privacy-card|\.chart-note|\.page-sub$|#aInfo|\.hx-info|\.sq-(note|foot|scope|col|ba|sc|state)|#hvAbout|\.how\b|\.upload-zone|#ecgZone|\.demo|noscript/,
    skip: 'text of the method or a version'
  },
  // ── All Numbers: the summary CSV is a print of these rows ──
  { id: 'table-text', at: /#tblBody/, col: 3, skip: 'reference range' },
  { at: /#tblBody/, col: 0, skip: 'name of a row' },
  { at: /#tblBody/, col: 4, skip: 'status' },
  { at: /#tblBody/, col: 2, skip: 'unit' },
  { at: /\.q-sub$/, t: /H10:(ecg|acc)|0 to 1|§3d|300 s/, skip: 'name of a channel or a scale' },
  {
    at: /./,
    t: /0 found does not prove|over 2 s|of 5-min epochs|per 5-min epoch|p5 of|10 s\b|pNN50|SDNN1|DFA α1|α[12]|SD[12](\/SD2)?$|about 5 % expected|1 Hz|1\/128 s|5-min (window|epochs)|30-s epochs|run\(s\) ≥3|run of 3 or more|over 2 s|match of 1|below 0\b|reference 50 or more|usual [\d.]+–[\d.]+|scale 0 to 1|CO₂/,
    skip: 'name, target or window'
  },
  { at: /\.pill$/, t: /^.*(?:below|or more|to \d).*$/, skip: 'limit of a grade' },
  { at: /nb-open|#nbCount/, skip: 'count of table rows' },
  // ── HRV page: rows with the names of the CSV ──
  { at: /\.hv-t>.*small/, t: R('· Covers #N % of the recording'), to: ['j:#cover'] },
  { at: /\.hv-t>.*(\.hv-n|small)/, skip: 'name of a row' },
  { id: 'hv', at: /\.hv-v>b$/, t: /^(.+)$/, to: (x) => both(x.row) },
  { at: /\.hv-t>/, not: /nt-scroll/, skip: 'reference range or status' },
  { at: /nt-scroll>\.hv-t>thead/, skip: 'name of a column' },
  // ── Overview ──
  tile(/#ovTiles.*ov-tv/, /^Heart rate/, ['j:hrv.time.hr']),
  tile(/#ovTiles.*ov-tv/, /^rMSSD/, ['j:hrv.time.rmssd']),
  tile(/#ovTiles.*ov-tv/, /^SDNN/, ['j:hrv.time.sdnn']),
  tile(/#ovTiles.*ov-tv/, /^Usable/, both('Analyzable')),
  { t: R('^#N ?% analyzable'), to: [both('Analyzable')] },
  { at: /#aOKmsg/, t: R('^Analyzed #N beats'), to: ['j:recording.beats'] },
  { at: /#aOKmsg/, t: R('· #N% analyzable'), to: ['j:quality.analyzablePct'] },
  { t: R('(?:^|· |of |^synthetic · )#N h(?: analysed| overnight|$| of ECG)'), at: /#ovCover|date-badge|#sidebarDataInfo|#aOKmsg|#ovPanels/, to: ['j:recording.durationMin*' + 1 / 60 + '~1'] },
  { t: R('^synthetic · #N h|· #N h$'), at: /#ecgChipName/, to: ['j:quality.fileSpanMin*' + 1 / 60 + '~1', 'j:quality.fileSpanMin*' + 1 / 60 + '~1'] },
  { at: /ctx-why/, t: R('^#N min · #N beats · #N Hz · #N × 5-min'), to: ['j:recording.durationMin', 'j:recording.beats', 'j:recording.sampleRateHz', 'j:recording.epochs5min'] },
  { at: /readiness-note/, t: R('^rMSSD #N ms\\.'), to: ['j:hrv.time.rmssd'] },
  { at: /readiness-note/, t: R('for age #N is ~#N ms'), to: ['j:personalization.profile.age', 'j:personalization.expectedRMSSDForAge'] },
  { at: /#srbScore|readiness-score$/, t: R('^#N ms$'), to: ['j:hrv.time.rmssd'] },
  tile(/rs-val/, /SDNN/, ['j:hrv.time.sdnn']),
  tile(/rs-val/, /pNN50/, ['j:hrv.time.pnn50']),
  tile(/rs-val/, /Rest HR|Session mean HR|HR floor/, ['j:personalization.restingHR']),
  tile(/rs-val/, /CVHR/, both('CVHR index')),
  tile(/rs-val/, /DFA/, both('DFA α1')),
  { at: /#nightNotes/, box: /PAC/, t: R('^#N$'), to: ['j:morphology.ectopy.pac'] },
  { at: /#nightNotes/, box: /PVC/, t: R('^#N$'), idle: 'no made-up recording has a PVC in the notes of the night', to: ['j:morphology.ectopy.pvc'] },
  { at: /#nightNotes/, box: /surge/, t: R('^#N$'), to: ['j:apnea.cvhrEvents'] },
  tile(/ov-row>b/, /^SD1 /, both('SD1')),
  tile(/ov-row>b/, /^SD2 /, both('SD2')),
  tile(/ov-row>b/, /^SD1\/SD2/, both('SD1/SD2')),
  tile(/ov-row>b/, /LF\/HF/, both('LF/HF')),
  tile(/ov-row>b/, /Beats used/, both('Beats (NN)')),
  { at: /ov-row>em/, box: /PVC/, t: R('^#N$'), to: [both('PVCs (V)')] },
  { at: /ov-row>em/, box: /PAC/, t: R('^#N$'), to: [both('PACs (S)')] },
  { at: /ov-row>b/, box: /PVC/, t: R('^#N%$'), to: ['j:morphology.ectopy.pvcBurdenPct'] },
  { at: /ov-row>b/, box: /PAC/, t: R('^#N%$'), to: ['j:morphology.ectopy.pacBurdenPct'] },
  { at: /ov-row>b/, box: /Data/, t: R(', #N Hz$'), to: ['j:recording.sampleRateHz'] },
  { at: /ov-row>b/, box: /Method/, skip: 'version' },
  { at: /ov-row>b/, box: /^Analysed/, t: R('^#N h$'), to: ['j:recording.durationMin*' + 1 / 60 + '~1'] },
  // ── Beats ──
  tile(/#btTiles.*ov-tv/, /^Beats found/, ['j:#beatsFound']),
  { t: R('^#N not assessed'), to: ['j:morphology.ectopy.beatsUnassessed'] },
  { t: R('#N assessed beats? · #N not assessed'), to: ['j:morphology.ectopy.beatsAssessed', 'j:morphology.ectopy.beatsUnassessed'] },
  { t: R('(?:^|of )#N assessed'), to: ['j:morphology.ectopy.beatsAssessed'] },
  tile(/#btTiles.*ov-tv/, /^PVC/, both('PVCs (V)')),
  tile(/#btTiles.*ov-tv/, /^PAC/, both('PACs (S)')),
  tile(/#btTiles.*ov-tv/, /^Intervals over/, ['j:hrv.time.longRRCount']),
  tile(/#ectopyBody.*q-val/, /PVCs/, both('PVCs (V)')),
  tile(/#ectopyBody.*q-val/, /PACs/, both('PACs (S)')),
  tile(/#ectopyBody.*q-val/, /Couplets/, both('Couplets')),
  tile(/#ectopyBody.*q-val/, /Bigeminy/, both('Bigeminy')),
  { at: /#ectopyBody/, box: /PVCs/, t: R('^#N% burden · #N of #N beats'), to: ['j:morphology.ectopy.pvcBurdenPct', 'j:morphology.ectopy.beatsAssessed', 'j:#beatsFound'] },
  { at: /#ectopyBody/, box: /PACs/, t: R('^#N% burden · #N of #N beats'), to: ['j:morphology.ectopy.pacBurdenPct', 'j:morphology.ectopy.beatsAssessed', 'j:#beatsFound'] },
  { t: R('^#N beats\\. A match'), to: ['j:#beatsFound'] },
  // median beat, intervals
  { at: /#medianBeatBody|medianBeat/, t: R('(?:PR) #N ms'), to: [both('PR interval')] },
  ...[
    ['QRS duration', /^QRS/],
    ['QT', /^QT$/],
    ['QTc (Bazett)', /^QTc \(B/],
    ['QTc (Fridericia)', /^QTc \(F/],
    ['PR interval', /^PR/],
    ['ST level', /^ST/]
  ].map(([m, row]) => ({ at: /tbl-scroll/, row, col: 1, t: /^(.+)$/, to: () => both(m) })),
  { at: /tbl-scroll/, row: /^(QRS|QT|PR|ST)/, skip: 'reference range or note' },
  { t: R('^irregularity #N$'), none: 'the RR irregularity of the rhythm screen' },
  { t: R('^#N of #N windows? marked'), to: ['j:morphology.afScreen.flaggedWindows', 'j:morphology.afScreen.windows'] },
  { t: R('^#N% of the analysed time marked · #N of #N windows?'), to: ['j:morphology.afScreen.flaggedTimePct', 'j:morphology.afScreen.flaggedWindows', 'j:morphology.afScreen.windows'] },
  {
    t: R('^Earlier RR rule: [^·]*· #N% of windows irregular · #N of #N windows? scored'),
    to: ['j:morphology.afScreen.rrRule.flaggedWindowsPct', 'j:morphology.afScreen.rrRule.windowsScored', 'j:morphology.afScreen.rrRule.windowsTotal']
  },
  { t: R('· #N refused over a dropout'), to: ['j:morphology.afScreen.rrRule.windowsSpanningGap'] },
  { t: R('^ΔRR entropy #N$'), to: ['j:morphology.afScreen.rrRule.deltaRREntropy'] },
  {
    t: R('^#N µV, noise control #N µV · median of #N windows? of #N beats(?: · largest #N µV at #N min of signal, noise control #N µV)?'),
    to: ['uv', 'controlUv', 'nWindows', 'nBeats', 'max.uv', 'max.tMin', 'controlMaxUv'].map((k) => 'j:morphology.tWaveAlternans.' + k)
  },
  { at: /#morphIntervals/, box: /QTc trend/, t: R('^#N$'), to: ['j:#trend.length'] },
  // ── Sleep and surges ──
  tile(/#slTiles.*ov-tv/, /^Surges/, both('CVHR index')),
  { at: /#slTiles/, t: R('^#N surges in (\\d+ h \\d+ min|\\d+ min) searched'), to: ['j:apnea.cvhrEvents', 'j:apnea.cvhrHours*60~2'] },
  { at: /#slTiles.*ov-tv/, box: /^Sleep/, t: /^(.+)$/, to: ['j:sleep.totalSleepMin'] },
  { at: /#slTiles.*ov-tv/, box: /^Awake/, t: /^(.+)$/, to: ['j:sleep.stageMinutes.Wake'] },
  { at: /#slTiles/, t: /^Light \+ Deep (\d+ h \d+ min|\d+ min)(?: · REM (\d+ h \d+ min|\d+ min))?/, to: ['j:sleep.stageMinutes.NREM', 'j:sleep.stageMinutes.REM'] },
  { t: /^(\d+ min) not staged/, to: ['j:sleep.unstagedMin'] },
  tile(/#slTiles.*ov-tv/, /^Breathing rate/, both('Resp rate')),
  tile(/#slTiles.*ov-tv/, /^Phase lock/, both('CRC PLV')),
  { t: R('highest value by chance: #N'), to: ['j:cardiorespiratory.crcPLVChance'] },
  { t: R('^#N surges · index #N/h'), to: ['j:apnea.cvhrEvents', both('CVHR index')] },
  { at: /#sleepStats.*b$/, box: /^Light/, t: /^(.+)$/, to: ['j:sleep.stageMinutes.NREM'] },
  { at: /#sleepStats.*b$/, box: /^Wake/, t: /^(.+)$/, to: ['j:sleep.stageMinutes.Wake'] },
  { at: /#sleepStats.*b$/, box: /^REM/, t: /^(.+)$/, to: ['j:sleep.stageMinutes.REM'] },
  { at: /#sleepStats.*b$/, box: /^Unstaged/, t: /^(.+)$/, to: ['j:sleep.unstagedMin'] },
  { t: R('^RSA efficiency #N$'), to: [both('RSA efficiency')] },
  { at: /#crcBody/, box: /^RSA swing/, t: R('^#N$'), to: [both('RSA amplitude')] },
  { t: R('^bpm · #N % of the record'), to: ['j:cardiorespiratory.rsaLeftOutFrac*100~3'] },
  { t: R('^CRC PLV #N$'), to: [both('CRC PLV')] },
  { at: /#crcBody/, box: /windows above chance/, t: R('^#N %$'), to: [both('Windows above chance')] },
  { box: /^Breathing rate from R-peak/, t: R('^#N$'), to: [both('EDR resp rate')] },
  { at: /#stabilityBody/, t: R('^slope → #N/h over #N windows'), to: [both('bσ(ln RMSSD)'), 'j:hrvStability.windows'] },
  { at: /#stabilityBody/, box: /^bσ/, t: R('^#N$'), to: [both('bσ(ln RMSSD)')] },
  { at: /#stabilityBody/, box: /^bs²/, t: R('^#N$'), to: [both('bs²(ln RMSSD)')] },
  { t: R('^surge density #N%'), to: [both('Surge escalation')] },
  // ── tiles of all metrics ──
  { at: /#trendBody.*mini-sub/, t: R('^median #N ms(?=$| · )'), to: ['j:hrv.time.rmssd'] },
  { at: /#trendBody.*mini-sub/, t: R('^median #N bpm(?=$| · )'), to: ['j:hrv.time.hr'] },
  { at: /#trendBody.*mini-sub/, t: R('no rate in #N windows?:'), to: ['j:#epochsNoRate'] },
  { at: /#trendBody.*how>summary/, t: R('^#N windows? with a rate from a part'), to: ['j:#epochsPartRate'] },
  { at: /#trendBody.*how>p/, t: /(\d\d:\d\d): (\d+) s/, to: (x, m, T, g) => ['j:#epm|' + m[1] + '|' + (g === 1 ? 'hhmm' : 'hrReadSec')] },
  ...[
    [/^Rest HR/, ['j:personalization.restingHR', 'c:Resting HR']],
    [/^VO₂max/, both('VO₂max adj')],
    [/^Ectopy/, null],
    [/^QTc/, both('QTc (Bazett)')],
    [/^HRV Stab/, both('bσ(ln RMSSD)')],
    [/^Mean HR/, ['j:hrv.time.hr']],
    [/^rMSSD/, ['j:hrv.time.rmssd']],
    [/^SDNN/, ['j:hrv.time.sdnn']],
    [/Analyzable/, both('Analyzable')],
    [/^Correction/, both('Correction')],
    [/^CVHR Index/, both('CVHR index')],
    [/^DFA α1/, both('DFA α1')],
    [/^Resp Rate/, both('Resp rate')],
    [/^RSA Eff/, both('RSA efficiency')],
    [/^CR Coup/, both('CRC PLV')],
    [/^LF\/HF/, both('LF/HF')],
    [/^Mean SQI/, both('Mean SQI')]
  ]
    .filter((x) => x[1])
    .map(([b, to]) => tile(/#kpiGrid.*kpi-val/, b, to)),
  { at: /#kpiGrid/, box: /^Mean HR/, t: /^median of (\d+) of \d+ windows/, to: ['j:#epochsRate'] },
  { at: /#kpiGrid/, box: /^Ectopy/, t: R('^#N% · #N PVC, #N PAC'), to: ['j:#pvcpac%', 'j:morphology.ectopy.pvc', 'j:morphology.ectopy.pac'] },
  { at: /#kpiQuality/, box: /mean SQI/, t: R('^#N$'), to: [both('Mean SQI')] },
  { at: /#kpiQuality/, box: /beat coverage/, t: R('^#N%$'), to: ['j:quality.coveragePct'] },
  { at: /#kpiQuality/, box: /analyzable/, t: R('^#N%$'), to: [both('Analyzable')] },
  // ── quality ──
  tile(/#qualityCard.*q-val/, /Analyzable/, both('Analyzable')),
  tile(/#qualityCard.*q-val/, /Beat coverage/, ['j:quality.coveragePct']),
  tile(/#qualityCard.*q-val/, /Correction/, both('Correction')),
  tile(/#qualityCard.*q-val/, /Mean SQI/, both('Mean SQI')),
  { t: R('^#N of #N min beat span · #N gap'), to: ['j:quality.activeMin', 'j:quality.spanMin', 'j:quality.gaps'] },
  { t: R('^#N replaced, .* #N interval-filter'), to: ['j:quality.beatsCorrected', 'j:quality.ectopicBeatsCorrected'] },
  tile(/#sqTableCard.*q-val/, /Mean SQI/, both('Mean SQI')),
  tile(/#sqTableCard.*q-val/, /^[^|]*\| Coverage \| H10:ecg/, ['j:quality.coveragePct']),
  tile(/#sqTableCard.*q-val/, /Epoch population/, ['j:recording.epochs5min']),
  { at: /#gangCount/, t: R('^#N$'), to: ['j:#events.length'] },
  // ── motion ──
  ...[
    [/Pearson/, 'pearsonR'],
    [/MAE/, 'mae'],
    [/Disagreement/, 'disagreementRatePct'],
    [/Mean Δ/, 'meanDelta']
  ].map(([b, k]) => ({ at: /acc-stat-v/, box: b, t: R('^#N%?$'), to: ['j:acc.edrAgreement.' + k] })),
  { at: /#accAgreementCard/, t: R('^#N paired'), to: ['j:acc.edrAgreement.pairedEpochs'] },
  {
    at: /#accAgreementCard/,
    t: R('\\(#N … #N br/min\\)|\\(#N … #N\\)'),
    to: ['j:acc.edrAgreement.limitsOfAgreement.0', 'j:acc.edrAgreement.limitsOfAgreement.1', 'j:acc.edrAgreement.limitsOfAgreement.0', 'j:acc.edrAgreement.limitsOfAgreement.1']
  },
  { at: /#accRRCard/, t: R('^#N ± #N$'), to: ['j:acc.respiratoryRate.mean', 'j:acc.respiratoryRate.sd'] },
  { at: /#accRRCard/, t: R('^#N%$'), to: ['j:acc.respiratoryRate.highConfidencePct'] },
  { at: /#accRRCard/, t: R('^of #N epochs'), to: ['j:acc.respiratoryRate.nEpochs30s'] },
  { at: /acc-consensus-val/, t: R('^#N%$'), to: ['j:acc.sleepStageConsensus.consensusRatePct'] },
  { at: /acc-consensus-sub/, t: R('^#N epochs? .*voted · #N ambiguous.* · #N conflict'), to: ['epochsVoted', 'epochsAbstained', 'conflicts'].map((k) => 'j:acc.sleepStageConsensus.' + k) },
  { at: /accStagingCard.*summary/, t: R('^#N conflicts'), to: ['j:acc.sleepStageConsensus.conflicts'] },
  { at: /mini-sub/, t: R('^de-gravitated accel · #N samples @ #N Hz'), to: ['j:acc.durationMin*240', 'j:acc.sampleRateHz'] },
  // ── event rows ──,
  { id: 'event', at: /gang-ev>\.ge-t$/, t: /^(\d\d:\d\d:\d\d)$/, to: (x) => ['j:#ev|' + x.box.split(' | ')[0] + '|' + x.box.split(' | ')[1] + '|t'] },
  { id: 'event', at: /gang-ev>/, t: R('^conf #N$'), to: (x) => ['j:#ev|' + x.box.split(' | ')[0] + '|' + x.box.split(' | ')[1] + '|conf'] },
  { id: 'event', at: /gang-ev>/, t: R('Δ#N bpm'), to: (x) => ['j:#ev|' + x.box.split(' | ')[0] + '|' + x.box.split(' | ')[1] + '|ampBpm'] },
  { id: 'event', at: /gang-ev>/, t: R('/ #Ns'), to: (x) => ['j:#ev|' + x.box.split(' | ')[0] + '|' + x.box.split(' | ')[1] + '|periodSec'] },
  { at: /gang-pill>b/, box: /autonomic_surge/, t: R('^#N$'), to: ['j:#evn|^autonomic_surge$'] },
  { at: /gang-pill>b/, box: /stage transitions/, t: R('^#N$'), to: ['j:#evn|^stage_'] },
  { at: /gang-pill>b/, box: /movement_onset/, t: R('^#N$'), to: ['j:#evn|^movement_onset$'] },
  { at: /gang-more|gangBody.*code/, skip: 'rest of a list, or the text of an example' },
  // ── companion files: no export holds the comparison ──
  { at: /#valBody.*mono/, col: 1, row: /^(RMSSD|SDNN)$/, t: R('^#N'), to: (x) => both(x.row.replace('RMSSD', 'rMSSD')) },
  /* The strap comparison reads each interval, also where the whole-record mean leaves some out. */
  { at: /#valBody.*mono/, col: 1, row: /^Mean RR$/, t: R('^#N'), to: ['r:mean'] },
  { at: /#hrBody.*mono/, col: 1, row: /^Mean HR/i, t: R('^#N'), to: () => both('Mean HR') },
  { id: 'companion', at: /#valBody.*mono/, t: R('#N(?:%| · #N%)?'), none: 'comparison with the RR file' },
  { id: 'companion', at: /#hrBody.*mono/, t: R('#N(?:–#N)?'), none: 'comparison with the HR file' },
  { id: 'companion', at: /#(rr|hr|acc)Status/, t: R('\\(#N (?:s|beats|samples)(?: @ #N Hz)?\\)'), none: 'size of a companion file' },
  // ── motion ──
  { id: 'posture', at: /acc-posture>.*pill>b/, t: R('^#N%$'), none: 'share of each posture' },
  { id: 'posture', at: /acc-posture-sub/, t: R('· #N position changes'), none: 'count of position changes' },
  { at: /#accBody.*pill/, t: R('^ACC breathing #N'), none: 'second breathing rate of the motion card' },
  { at: /#accBody.*pill>b/, box: /EDR/, t: R('^#N$'), to: [both('EDR resp rate')] },
  { at: /#accBody.*pill/, t: R('^Δ #N'), none: 'difference from the second breathing rate' },
  { at: /#accBody.*(q-note|mini-sub)/, t: R('#N(?:%| high-motion| samples @)'), none: 'motion card note' },
  { at: /#accBody.*mini-sub/, t: R('@ #N Hz'), to: ['j:acc.sampleRateHz'] },

  { at: /#accGaitCard.*q-note/, t: R('sampled at #N Hz'), to: ['j:acc.sampleRateHz'] },
  { at: /acc-conflict-row>\.ge-t/, t: /^(\d\d:\d\d)$/, to: (x, m) => ['j:#conf|' + m[1]] },
  { at: /#acc(Agreement|RR|Staging|Gait)Card.*(q-note|pill)/, skip: 'limit or method of a motion card' },
  // ── main wave, ectopy, QT ──
  ...[
    ['median of', 'nBeats'],
    ['normal beats · R', 'rAmplitude'],
    ['µV · T', 'tAmplitude']
  ].map(([b, k]) => ({ at: /#medianBeatStats/, before: b, t: R('^#N$'), to: ['j:morphology.intervals.' + k] })),
  { at: /#medianBeatStats/, before: 'µV · P', t: R('^#N$'), none: 'height of the P wave' },
  { at: /#morphIntervals.*mini-sub/, t: R('^#N × 15-min .* #N–#N ms'), to: ['j:#trend.length', 'j:#qtc|min', 'j:#qtc|max'] },
  { at: /#kpiGrid.*kpi-val/, box: /^Ectopy/, t: R('^#N$'), to: ['j:#ect'] },
  { at: /ov-row>em/, box: /^Normal/, t: R('^#N$'), to: ['j:#normal'] },
  { at: /ov-row>b/, box: /^Normal/, t: R('^#N%$'), to: ['j:#normalPct'] },
  { at: /ov-ring>\.b/, t: R('^#N%$'), to: ['j:#normalPct'] },
  { at: /#nightNotes/, box: /flat trace/, t: R('^#N$'), none: 'count of flat stretches' },
  { at: /#bt(Match|Dots|Night)/, t: R('^#N beats|^#N–#N ms, all beats|draws #N interval'), none: 'count or range of a beat chart' },
  { at: /#btMatch.*text/, skip: 'scale of a chart' },
  // ── notes ──
  { at: /#(cvhr|hr)Body.*q-note/, t: /(?<=leaves out .*)(\d+)(?= s (?:at|of|where|with|beside|for|in|near|around|because|after|before|while)\b)/, none: 'seconds that the heart-rate line leaves out' },
  { at: /#slNight.*foot/, t: R('#N min'), none: 'minutes that the surge search leaves out' },
  { at: /#crcBody.*q-note/, t: /all \d+ copies/, skip: 'number of copies of the method' },
  { at: /#crcBody.*q-note/, t: R('(0\\.\\d+)[^\\d]+(0\\.\\d+)'), to: ['j:cardiorespiratory.plvDuringSurges', 'j:cardiorespiratory.plvBaseline'] },
  { at: /readiness-zone/, t: R('#N %$'), none: 'change of rMSSD from start to end' },
  { at: /readiness-zone/, t: R('first #N and the last #N'), none: 'epochs of that change' },
  { at: /#sqTableCard.*q-val/, t: /^(.+)$/, none: 'signal quality fact with no field' },
  { at: /#sqTableCard|#qualityCard.*q-note|#stabilityCard.*span|#morphIntervals.*q-note|#gangBody.*note/, skip: 'method' },
  // ── time ──
  { at: /#ovNight/, t: /^(\d{4}-\d\d-\d\d)$/, to: ['j:#date'] },
  { at: /#ovRange/, t: /^(\d\d:\d\d) – (\d\d:\d\d) \((\d+\.\d) h\)/, to: ['j:#clock|start|5', 'j:#clock|end|5', 'j:quality.fileSpanMin*' + 1 / 60 + '~1'] },
  { at: /#aOKmsg/, t: R('from #N h of ECG'), to: ['j:recording.durationMin*' + 1 / 60 + '~1'] },
  ...[
    ['hr', 'hr'],
    ['resp', 'respRate'],
    ['rmssd', 'rmssd']
  ].map(([a, f]) => ({
    id: 'cursor-' + a,
    at: new RegExp('#[ts]lv-' + a),
    t: R('^#N$'),
    ...(a === 'hr' ? { none: 'heart rate at the cursor' } : { to: (x, m, T) => ['j:#ep|' + T.find((y) => /#(tl|sl)Tag/.test(y.at)).t + '|' + f] })
  })),
  { at: /#[ts]lv-/, t: /^(.+)$/, none: 'value at the cursor' },
  { at: /#(tl|sl)Tag|#tlChip|#scopeReadout|#ovBeat/, skip: 'place of the cursor or one beat' },
  // ── profile ──
  { at: /prof-sublabel/, t: R('sleeping floor #N \\+ 8 = #N'), to: ['j:personalization.restingHRNocturnalFloor', 'j:personalization.restingHR'] },
  { at: /prof-sublabel/, t: R('= #N$'), to: ['j:personalization.hrMax'] },
  { at: /prof-sublabel/, t: R('norm #N · '), none: 'VO₂max norm of the age and sex' },
  { at: /prof-sublabel/, t: R('avg #N cm'), to: ['j:personalization.assumedDefaults.heightCm'] },
  { at: /prof-sublabel/, t: R('avg #N kg'), to: ['j:personalization.assumedDefaults.weightKg'] },
  { at: /prof-sublabel/, t: R('default #N ·|\\(age #N\\)'), to: ['j:personalization.assumedDefaults.age', 'j:personalization.assumedDefaults.age'] },
  { at: /prof-sublabel/, skip: 'method of a norm' },
  { at: /prof-derived/, not: /pdi-formula|pd-norm/, t: R('^#N bpm'), to: ['j:personalization.hrMax'] },
  { id: 'profile', at: /prof-derived/, not: /pdi-formula|pd-norm/, t: R('#N'), none: 'derived body value' },
  { at: /\.dxl/, skip: 'license' },
  // ── several recordings ──
  { at: /ri-date/, t: /^(\d{4}-\d\d-\d\d \d\d:\d\d)$/, to: (x, m, T) => ['j:#recDate|' + recNo(x, T)] },
  { at: /ri-q/, t: R('^#N%$'), to: (x, m, T) => ['j:#rec|' + recNo(x, T) + '|quality.analyzablePct'] },
  { at: /ri-sub/, t: R('^#N h'), to: (x, m, T) => ['j:#rec|' + recNo(x, T) + '|recording.durationMin*' + 1 / 60 + '~1'] },
  { at: /ri-sub/, t: R('rMSSD #N'), to: (x, m, T) => ['j:#rec|' + recNo(x, T) + '|hrv.time.rmssd'] },
  { at: /sec-label/, t: R('^Recordings · #N$'), to: ['j:#nights|n@recording.startEpochMs'] },
  { at: /cn-spark.*nt-d>title/, t: R('^(\\d{4}-\\d\\d-\\d\\d): #N'), to: (x, m, T, g) => (g === 1 ? ['j:#night|' + m[1] + '|date'] : ['j:#night|' + m[1] + '|' + XNF[x.row]]) },
  { at: /cn-spark.*nt-m>title/, t: R('^mean #N'), to: (x) => ['j:#xn|' + XN[x.row] + '|central.mean'] },
  { at: /nt-d>title/, box: NC, t: R('^(\\d{4}-\\d\\d-\\d\\d): #N'), to: ncTo },
  { at: /nt-now>b/, box: NC, t: R('^#N$'), to: (x, m, T) => ['j:#night|' + lastDate(x, T) + '|' + NCF[ncName(x)]] },
  { at: /nt-now>span/, t: /^on (\d{4}-\d\d-\d\d)$/, to: (x, m) => ['j:#night|' + m[1] + '|date'] },
  { at: /#ntTiles.*small/, t: R('^of #N$'), to: ['j:#nights|n@recording.startEpochMs'] },
  { at: /#ntTiles.*ov-tv$/, box: /^Nights/, t: R('^#N$'), to: ['j:#nights|n@recording.startEpochMs'] },
  { at: /#ntTiles.*ov-ts/, t: /^(\S+) to (\S+)$/, to: ['j:#edge|first', 'j:#edge|last'] },
  { at: /#ntTiles.*ov-tv/, box: /^Time with/, t: /^(.+)$/, to: ['j:#nights|sum@recording.durationMin'] },
  { at: /#ntTiles.*ov-ts/, t: /^from (.+ min) to (.+ min) in/, to: ['j:#nights|min@recording.durationMin', 'j:#nights|max@recording.durationMin'] },
  { at: /#ntTiles.*ov-tv/, box: /^Lowest/, t: R('^#N$'), to: ['j:#nights|min@quality.analyzablePct'] },
  { at: /#ntTiles.*ov-ts/, t: R('^highest #N %'), to: ['j:#nights|max@quality.analyzablePct'] },
  { at: /cn-table.*mono$/, col: 2, t: R('^#N'), to: (x) => ['j:#xn|' + XN[x.row] + '|central.mean'] },
  { at: /cn-table.*mono>span/, col: 2, t: R('^±#N'), to: (x) => ['j:#xn|' + XN[x.row] + '|central.sd'] },
  { at: /cn-table.*mono$/, col: 3, t: R('^#N%?$'), to: (x) => ['j:#xn|' + XN[x.row] + '|central.cv'] },
  { at: /cn-table.*mono$/, col: 4, t: R('^#N'), to: (x) => ['j:#xn|' + XN[x.row] + '|trend.slopePerIndex'] },
  { at: /cn-table.*mono$/, col: 5, t: R('^#N'), to: (x) => ['j:#xn|' + XN[x.row] + '|trend.mannKendall.tau'] },
  { at: /cn-table.*mono>span/, col: 5, t: /^p ?([\d.]+)$/, to: (x) => ['j:#xn|' + XN[x.row] + '|trend.mannKendall.p'] },
  { at: /cn-table.*cn-z/, t: R('^#Nσ'), to: (x) => ['j:#xn|' + XN[x.row] + '|baseline.zLatest'] },
  { at: /cn-head-item/, t: /^(.+?) ([-+][\d.]+)σ/, to: (x, m) => ['j:#xn|' + XN[m[1]] + '|baseline.zLatest'], g0: 2 },
  { at: /#crossNight|#ntSaid|#ntCharts|nt-t|#nt/, skip: 'note, scale or table of the nights page' },
  // ── short records and records with gaps ──
  { at: /#sidebarDataInfo|#ovCover|#aOKmsg/, t: R('(?:· |^|from )#N min(?: of ECG| analysed|$)'), to: ['j:recording.durationMin'] },
  { at: /#ovPanels.*ov-row>b|date-badge/, t: R('(?:^|· )#N min$'), to: ['j:recording.durationMin'] },
  { at: /#ovTiles.*ov-tv|#btTiles.*ov-tv/, t: /^([—–])$/, none: 'dash of a tile' },
  { t: R('#N% (?:of the record is analyzable|beat coverage)'), to: [both('Analyzable')] },
  { at: /kpi/, t: R('^#N% covered · #N% clean'), to: ['j:quality.coveragePct', 'j:quality.cleanBeatPct'] },
  { at: /kpi/, t: R('^#N min off-body · #N gaps?'), to: ['j:quality.gapMin', 'j:quality.gaps'] },
  { at: /kpi-val/, box: /Coverage|Usable|Low confidence|covered|Analyzable/i, t: R('^#N%$'), to: ['j:quality.analyzablePct'] },
  { at: /#ectopyBody.*q-sub/, t: R('^— · #N of #N beats assessed'), to: ['j:morphology.ectopy.beatsAssessed', 'j:quality.mainWave.nBeats'] },
  { at: /ov-none/, t: R('None of the #N beats'), to: ['j:quality.mainWave.nBeats'] },
  { at: /#nightNotes/, t: R('^#N$'), none: 'count of windows with no value' },
  { at: /#qualityCard.*q-sub/, t: R('^#N replaced, as'), to: ['j:quality.beatsCorrected'] },
  { at: /#qualityCard.*q-sub/, t: R('^#N of #N min beat span'), to: ['j:quality.activeMin', 'j:quality.spanMin'] },
  { at: /#sqDriftCard/, skip: 'method of the clock card' },
  { at: /ctx-conf/, t: R('(?:across a |\\()#N(?:-min span| gaps)'), none: 'span or gaps of the warning' },
  // ── small texts ──
  { at: /sl-pct/, box: /Light/, t: R('· #N%'), to: ['j:#pct|NREM'] },
  { at: /sl-pct/, box: /REM/, t: R('· #N%'), to: ['j:#pct|REM'] },
  { at: /kpi-sub/, t: R('^median of #N of'), to: ['j:recording.epochs5min'] },
  { at: /kpi-sub/, t: R('of #N windows$'), none: 'the JSON counts the used windows only' },
  { at: /dx-fit>text/, skip: 'scale of a chart' },
  { at: /q-sub|rs-label|q-note|pill-note|ctx-conf|readiness-tier|kpi-sub|\.tl-foot|gang-pill|mini-sub|ov-ts|ctx-main/, skip: 'limit, count of windows or method in a note' },
  { at: /ri-sub|#aOKmsg|#nightNotes.*li>a$|#srbNote/, skip: 'note' },
  { at: /#ecgChipName/, t: R('· #N nights$'), to: ['j:#nights|n@recording.startEpochMs'] },
  { at: /kpi-val/, box: /^(AF Screen|Ectopy)/, t: /^([—–])$/, none: 'dash of a tile' }
];
/** The notes and ranges of the table are text. The CSV holds the same text. */
export const clicks = { json: '#btnJSON', csv: '#btnCSV', rr: '#btnRR', hrv: '#btnHRV', hypJ: '[data-act="hypnoExport"][data-fmt="json"]', hypC: '[data-act="hypnoExport"][data-fmt="csv"]' };

/** Paths of the JSON that hold no result: schema, units, names, method, clock axis, limits. */
export const META =
  /crcShifts$|^(kernel|schema|reserved)|\.(units|refs|thresholds|timing|edgeSettle)\.|computeStart|computeEnd|epochGrid|startEpochMs|tMs$|TMs$|tMin$|sleep\.engine|windowSec|freqResHz|sampleGridMs|personalization\.(profile|assumedDefaults)/;

// ── a loaded export: the review card shows the numbers of the file ──
export function reviewExports(files) {
  let j = JSON.parse(files.json);
  const list = Array.isArray(j) ? j : j.recordings || [j];
  j = list[0];
  const ev = [...(j.ganglior_events || [])];
  return {
    j: {
      get: (k) => {
        if (k[0] !== '#') return dig(j, k);
        const [n, t, imp] = k.slice(1).split('|');
        if (n === 'startS') return Math.floor(j.recording.startEpochMs / 1000);
        if (n === 'more') return ev.length - 40;
        const e = ev.find(
          (e) => e.t === t && (imp === 'Autonomic surge' ? e.impulse === 'autonomic_surge' : imp === 'Movement' ? e.impulse === 'movement_onset' : 'Sleep stage · ' + e.impulse.slice(6) === imp)
        );
        return e && (n === 't' ? e.t : e.conf);
      },
      raw: j
    },
    ...(files.hrv ? { h: { get: () => Date.parse(csvRows(files.hrv)[1][0].replace(' ', 'T') + 'Z') / 1000 } } : {})
  };
}
/** A file that the buttons save beside a loaded export must hold the same recording. */
export const reviewPairs = (exp) => (exp.h ? [['h:start', 'j:#startS', 1, 'other record']] : []);
const ERV = {
  'Mean HR': 'hrv.time.hr',
  SDNN: 'hrv.time.sdnn',
  rMSSD: 'hrv.time.rmssd',
  pNN50: 'hrv.time.pnn50',
  'LF/HF': 'hrv.frequency.lfhf',
  Analyzable: 'quality.analyzablePct',
  'Mean SQI': 'quality.meanSQI',
  Beats: 'recording.beats'
};
export const reviewRules = [
  { not: /erv-|#ecgReviewCard/, shown: false, skip: 'hidden in a review' },
  { at: /tl-tools|\.tl-b$/, skip: 'control' },
  { at: /tl-tools|scopeGridNote|tlRule|\.tl-y/, skip: 'control or scale' },
  { at: /erv-(meta|disc)|\.dxl/, skip: 'build or license' },
  { at: /k-sub/, skip: 'unit' },
  { at: /k-lab/, skip: 'name' },
  { at: /k-val/, t: /^(.+)$/, to: (x) => ['j:' + ERV[Object.keys(ERV).find((k) => x.box.split(' | ').includes(k))]] },
  ...[
    ['Mean HR #N bpm', 'Mean HR'],
    ['SDNN #N ms', 'SDNN'],
    ['rMSSD #N ms', 'rMSSD'],
    ['analyzable #N%', 'Analyzable']
  ].map(([t, k]) => ({ at: /erv-imp/, t: R(t), to: ['j:' + ERV[k]] })),
  { at: /erv-sub/, t: R('· #N min · #N beats'), to: ['j:recording.durationMin', 'j:recording.beats'] },
  { at: /erv-tlrow/, t: /^(\d\d:\d\d:\d\d)$/, to: (x, m) => ['j:#t|' + m[1] + '|' + x.after] },
  { at: /erv-tlrow/, t: R('^conf #N$'), to: (x) => ['j:#conf|' + x.box.split(' | ')[0] + '|' + x.box.split(' | ')[1]] },
  { at: /erv-none/, t: R('#N more'), to: ['j:#more'] },
  { at: /\.logo-sub|\.version-badge|\.privacy-card|\.page-sub$|\.demo|\.upload-zone|#ecgZone|\.synth/, skip: 'text of the method or a version' },
  otherRecord(/erv-|#ecgReviewCard/)
];
/** Each export of this page. An export with no file in a state is printed with the words of the page. */
export const EXPORTS = { json: 'JSON', csv: 'summary CSV', rr: 'RR text file', hrv: 'HRVDex CSV', edf: 'EDF file', hypJ: 'sleep stages, JSON', hypC: 'sleep stages, CSV' };
