// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// Input of the Integrator scenes: example exports of made-up nights, moved by whole days, and exports changed from them.
import { example } from './shared.mjs';
const DAY = 864e5;
/* Each stamp in ms and each date in a text moves by the same count of days. */
const move = (v, d) =>
  typeof v === 'number'
    ? v > 1.6e12 && v < 1.9e12
      ? v + d * DAY
      : v
    : typeof v === 'string'
      ? v.replace(/20\d\d-\d\d-\d\d/g, (s) => new Date(Date.parse(s + 'T00:00:00Z') + d * DAY).toISOString().slice(0, 10))
      : Array.isArray(v)
        ? v.map((x) => move(x, d))
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, move(x, d)]))
          : v;
const to = (j, date) => {
  const t = j.recording?.startEpochMs;
  if (t == null) throw Error('an input with no start');
  return move(j, Math.round((Date.parse(date + 'T00:00:00Z') - Math.floor(t / DAY) * DAY) / DAY));
};
export function make(putBytes) {
  const put = (d, n, j) => putBytes(d, n + '.json', JSON.stringify(j));
  const N = '2026-06-13',
    ecg = example('night-ecg'),
    oxy = example('night-oxy');
  const cpap = () => example('night-cpap'),
    ppg = () => example('night-ppg'),
    mot = () => example('night-motion'),
    eeg = () => example('night-eeg'),
    glu = () => example('night-glucose');
  put('demo', 'ecg', ecg);
  put('demo', 'oxy', oxy);
  for (const [k, j] of [
    ['ecg', ecg],
    ['oxy', oxy],
    ['cpap', cpap()],
    ['ppg', ppg()],
    ['motion', mot()],
    ['eeg', eeg()],
    ['glucose', glu()]
  ])
    put('night', k, j);
  put('single', 'ecg', ecg);
  put('apart', 'ecg', ecg);
  put('apart', 'ppg', to(example('night-ppg'), '2026-06-20'));
  put('nostamp', 'ecg', ecg);
  put('nostamp', 'eeg', example('eeg-nostamp'));
  /* Each night is its own file: own content id and own values, or the page takes the later ones as copies of the first. */
  const copy = (j) => JSON.parse(JSON.stringify(j)),
    own = (j, from, i) => JSON.parse(JSON.stringify(j).replaceAll(from, from.slice(0, 11) + 'abcdef'[i]));
  const SL = [-0.0152, 0.0113, -0.0047, 0.0208],
    RM = [38.9, 33.4, 41.7, 29.6],
    OD = [2, 5.3, 1.1, 8.4],
    AH = [1.4, 2.6, 0.9, 3.7];
  for (let i = 0; i < 4; i++) {
    const d = new Date(Date.parse(N) + i * DAY).toISOString().slice(0, 10),
      e = own(to(ecg, d), ecg.recording.contentId, i),
      o = own(move(oxy, i), oxy[0].contentId, i),
      c0 = move(cpap(), i),
      c = own(c0, c0.recording.contentId, i);
    e.hrvStability.mean_lnRMSSD_slope = SL[i];
    Object.assign(e.hrv.time, { rmssd: RM[i], wholeRecordRMSSD: RM[i] + 0.3, sdnn: RM[i] + 11.2, wholeRecordSDNN: RM[i] + 41.6 });
    if (e.measurement?.rmssd) e.measurement.rmssd.value = RM[i];
    if (e.measurement?.sdnn) e.measurement.sdnn.value = RM[i] + 11.2;
    o[0].odi4.rate = OD[i];
    o[0].stats.minSpo2 = 88 - i;
    if (o[0].measurement?.odi4) o[0].measurement.odi4.value = OD[i];
    c.metrics.residualAHI = AH[i];
    put('nights', 'ecg' + i, e);
    put('nights', 'oxy' + i, o);
    put('nights', 'cpap' + i, c);
  }
  put('nights', 'glucose', glu());
  /* A strap that says how the body lies: the first part on the back, the other part on a side. */
  const pos = copy(ecg);
  Object.assign(pos.timeseries, { postureRule: 2, postureMount: 'h10-strap' });
  pos.timeseries.epochs.forEach((e, i, a) => {
    e.position = i < a.length / 2 ? 'supine' : 'left';
    delete e.positionReason;
  });
  put('position', 'ecg', pos);
  put('position', 'oxy', oxy);
  /* A strap record in two parts with 20 minutes between them. */
  const gap = copy(ecg),
    t0 = ecg.recording.startEpochMs;
  gap.recording.coverage = {
    kind: 'sparse',
    spanSec: 7108,
    segments: [
      { startMs: t0, durSec: 3000 },
      { startMs: t0 + 42e5, durSec: 2908 }
    ]
  };
  put('gaps', 'ecg', gap);
  put('gaps', 'oxy', oxy);
  /* Breathing in waves: the ring gives two episodes and the strap a higher index. */
  const pb = copy(oxy),
    pe = copy(ecg);
  pb[0].oscillations = { ...(pb[0].oscillations || {}), episodeCount: 2 };
  if (pe.apnea) pe.apnea.cvhrIndex = 14.3;
  put('waves', 'ecg', pe);
  put('waves', 'oxy', pb);
  /* Beat intervals of the firmware beside the ones of the ECG, by window of five minutes; one window has no pair. */
  const bi = copy(ecg),
    W = bi.timeseries.epochs;
  bi.validation = {
    source: 'device-rr',
    beatsCompared: 6816,
    nDevice: 6821,
    dMeanPct: 0.1,
    dRMSSDPct: 2.7,
    dSDNNPct: 0.4,
    alignment: { sampleMs: 7.7 },
    epochs: {
      epochSec: 300,
      sampleMs: 7.7,
      pts: W.map((e, i) =>
        i === 4
          ? { tMs: e.tMs, nSelf: 290, nDev: 0, nPair: 0, diffMs: null, absMs: null, wrongAbsMs: null, reason: 'too-few-pairs' }
          : { tMs: e.tMs, nSelf: 290 + i, nDev: 291 + i, nPair: 288 + i, diffMs: +(0.31 + i * 0.07).toFixed(2), absMs: +(2.14 + i * 0.13).toFixed(2), wrongAbsMs: +(31.6 + i).toFixed(1), reason: null }
      )
    }
  };
  put('beats', 'ecg', bi);
  put('beats', 'oxy', oxy);
}
