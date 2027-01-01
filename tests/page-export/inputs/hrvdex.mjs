// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// Input of the HRVDex scenes: morning readings and nights from a formula.
import { exampleBytes, rand } from './shared.mjs';
// Made-up readings: a slow wave, a weekly wave and small noise from a fixed seed. Each reading is one row of a Welltory file.
const HEAD =
  'Date,Time,Stress(HRV),Energy(HRV),Focus,ANS balance(SNS),ANS balance(PSNS),Coherence index,HRV Score,CV,Measurement HR,Mean RR,SDNN,rMSSD,MxDMn,pNN50,AMo50,Mode,Total power,HF,LF,VLF,Health';
function row(day, hm, r) {
  const w = Math.sin(day / 5) + 0.4 * Math.sin((2 * Math.PI * day) / 7) + 0.5 * (r() - 0.5),
    n = (x, d = 1) => x.toFixed(d);
  const rmssd = 42 + 11 * w,
    sdnn = 58 + 12 * w + 4 * r(),
    hr = 60 - 4 * w,
    hf = 520 + 230 * w,
    lf = 640 + 150 * r(),
    vlf = 900 + 300 * r(),
    stress = 38 - 16 * w,
    t = new Date(Date.UTC(2026, 4, 1 + day)).toISOString().slice(0, 10) + 'T' + hm + ':00';
  return [
    t,
    t,
    n(stress),
    n(62 + 14 * w),
    n(60 + 10 * r()),
    n(24 - 9 * w),
    n(50 + 9 * w),
    n(45 + 12 * r()),
    n(55 + 12 * w),
    n((sdnn * hr) / 600, 2),
    n(hr),
    n(60000 / hr, 2),
    n(sdnn, 3),
    n(rmssd, 3),
    n(0.3 + 0.05 * w, 3),
    n(Math.max(0.4, 18 + 11 * w), 2),
    n(38 - 7 * w),
    n(60 / hr, 3),
    n(hf + lf + vlf),
    n(hf),
    n(lf),
    n(vlf),
    n(80 + 10 * r())
  ];
}
// `blank(day)` names the columns that are empty on that day; `skip(day)` leaves a day out; `late` adds an evening reading.
function csv(seed, days, { blank = () => [], skip = () => false, late = false } = {}) {
  const r = rand(seed),
    H = HEAD.split(','),
    l = [HEAD];
  for (let d = 0; d < days; d++)
    for (const hm of late ? ['06:40', '21:15'] : ['06:40']) {
      const v = row(d, hm, r);
      if (skip(d)) continue;
      for (const c of blank(d)) {
        const i = H.indexOf(c);
        if (i < 0) throw new Error('no column ' + c);
        v[i] = '';
      }
      l.push(v.join(','));
    }
  return l.join('\n') + '\n';
}
const BLANKS = { blank: (d) => (d % 4 === 1 ? ['HF', 'LF', 'VLF', 'Total power'] : d % 5 === 2 ? ['Stress(HRV)', 'Energy(HRV)', 'pNN50'] : []), skip: (d) => d > 9 && d < 17 };
// One made-up export of another node, a night of eight hours. `rec`, `time`, `hrv` and `freq` replace fields.
function night(day, r, { rec = {}, time = {}, hrv = {}, freq = {} } = {}) {
  const w = Math.sin(day / 3) + 0.4 * (r() - 0.5),
    q = (x, d = 1) => +x.toFixed(d),
    hr = 56 - 3 * w,
    hf = q(480 + 160 * w),
    lf = q(600 + 120 * r()),
    vlf = q(850 + 200 * r());
  return {
    schema: { name: 'ganglior.node-export', version: '1.0', node: 'ECGDex' },
    recording: { startEpochMs: Date.UTC(2026, 4, 1 + day, 22, 30), offsetMin: null, durationMin: 480, beats: 26000, longRecording: true, ...rec },
    hrv: {
      time: { hr: q(hr), meanRR: q(60000 / hr), sdnn: q(55 + 9 * w), rmssd: q(40 + 8 * w), pnn50: q(17 + 6 * w), ...time },
      frequency: { totalPower: q(hf + lf + vlf), hf, lf, vlf, ...freq },
      ...hrv
    },
    ganglior_events: []
  };
}
const WHOLE = { time: { wholeRecordSDNN: 96.4, wholeRecordRMSSD: 41.7 } },
  NOTIME = { sdnn: null, rmssd: null, pnn50: null, hr: null, meanRR: null },
  NOFREQ = { totalPower: null, hf: null, lf: null, vlf: null };
// One reading with some of its columns replaced, or a night that a generator wrote.
const oneRow = (seed, put, more = {}) => {
  const H = HEAD.split(','),
    v = row(3, '06:40', rand(seed));
  for (const [k, x] of Object.entries(put)) {
    const i = H.indexOf(k);
    if (i < 0) throw new Error('no column ' + k);
    v[i] = x;
  }
  return [[HEAD, ...Object.keys(more)].join(','), [...v, ...Object.values(more)].join(',')].join('\n') + '\n';
};
/* SDNN is 40 each day and the other columns change. A constant rMSSD reaches the axis fault of `ticks()` in the page of main (a span in the last digit of the number, a loop with no end), and an old page with an error is no baseline. */
const same = (seed, days) => {
  const r = rand(seed),
    k = HEAD.split(',').findIndex((x) => x === 'SDNN');
  if (k < 0) throw new Error('no column SDNN');
  return (
    [
      HEAD,
      ...Array.from({ length: days }, (_, d) => {
        const v = row(d, '06:40', r);
        v[k] = '40.000';
        return v.join(',');
      })
    ].join('\n') + '\n'
  );
};
const nights = (seed, l) => {
  const r = rand(seed);
  return JSON.stringify(
    l.map((o, d) => night(d, r, o)),
    null,
    1
  );
};
const late = () => {
  const [h, ...l] = csv(16, 6, { late: true }).trim().split('\n');
  return [h, ...l.filter((x) => x.includes('T21:15'))].join('\n') + '\n';
};
export function make(put) {
  put('one', 'readings.csv', csv(11, 40));
  put('single', 'reading.csv', csv(12, 1));
  put('blanks', 'readings.csv', csv(13, 30, BLANKS));
  put('twice', 'readings.csv', csv(14, 20, { late: true }));
  put('node', 'ecgdex.json', exampleBytes('ecg-minute'));
  // each reason that this node can write for a refused row; the newest row is a refused one
  put(
    'refused',
    'nights.json',
    nights(21, [
      {},
      { rec: { beats: 12 } },
      { time: NOTIME, freq: NOFREQ, hrv: { absentReason: 'zero-span' } },
      { time: NOTIME, freq: { ...NOFREQ, reason: 'zero-variance' } },
      {},
      { time: NOTIME, freq: NOFREQ, hrv: { absentReason: 'made-up-reason' } },
      { rec: { validity: { seams: 2 } } }
    ])
  );
  // window medians win, the newest night is of the other kind, and a generator wrote one
  put('kinds', 'nights.json', nights(22, [{}, {}, {}, {}, WHOLE]));
  put('kinds', 'generated.csv', oneRow(22, {}, { 'Duration min': '480', 'Recording mode': 'overnight', Synthetic: 'true' }));
  put('nokind', 'nights.json', nights(23, [WHOLE, ...Array(4).fill({ rec: { longRecording: null } })]));
  put('whole', 'nights.json', nights(24, [{}, WHOLE, WHOLE, WHOLE]));
  put('units', 'reading.csv', oneRow(25, { SDNN: '0.31', rMSSD: '0.27', HF: '5200.0' }));
  put('unit', 'reading.csv', oneRow(26, { SDNN: '0.31' }));
  // the warnings about the unit of MxDMn, about a high stress score and about values outside their range
  put('nounit', 'reading.csv', oneRow(28, { MxDMn: '1.200', Mode: '', 'Mean RR': '', 'Stress(HRV)': '82.0', 'Energy(HRV)': '20.0', VLF: '6000.0', 'Total power': '7300.0' }));
  put('msmode', 'reading.csv', oneRow(31, { MxDMn: '1.200', Mode: '840.0', 'Mean RR': '850.0' }));
  put('seconds', 'reading.csv', oneRow(29, { MxDMn: '1.200', Mode: '', 'Mean RR': '1.010' }));
  put('range', 'reading.csv', oneRow(30, { Mode: '4.100', SDNN: '910.000' }));
  put('still', 'readings.csv', same(27, 20));
  put('noscope', 'readings.csv', late());
  put('junk', 'notes.txt', 'no reading in this file\n');
}
