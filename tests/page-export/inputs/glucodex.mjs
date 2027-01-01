// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// Input of the GlucoDex scenes: a glucose record and a food diary from a formula.
import { example, onNight } from './shared.mjs';
const H = 36e5,
  DAY = 864e5,
  D0 = Date.UTC(2026, 4, 11),
  MIN = 6e4;
const MEALS = [
  [450, 'Breakfast', 'medium'],
  [750, 'Lunch', 'heavy'],
  [1110, 'Dinner', 'medium']
];
const p2 = (v) => String(v).padStart(2, '0');
const stamp = (t, sep = 'T') => {
  const d = new Date(t);
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}${sep}${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
};
// A glucose record of `days` days from 09:00 of 11 May 2026: meals, a morning rise, nights with a dip, and gaps.
function glucose(days, mmol) {
  let seed = 20260511,
    ar = 0;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const start = D0 + 9 * H,
    end = start + days * DAY,
    carbs = [],
    amp = [],
    rows = [];
  for (let d = 0; d <= days; d++) {
    const g = MEALS.map((m, i) => 32 + [14, 34, 24][i] * rnd() * 1.5);
    carbs.push(g);
    amp.push(g.map((c, i) => c * [1.35, 1.25, 1.05][i]));
  }
  const dawn = (d) => [0, 14, 22, 9, 18, 25, 12, 20, 0, 16, 24, 11, 19, 27][d % 14],
    low = (d) => ({ 3: 38, 10: 47 })[d % 14] || 0;
  const cut = [
    [3 * DAY + 13 * H, 3 * DAY + 16 * H],
    [7 * DAY - H, 8 * DAY + H],
    [11 * DAY + 2 * H, 11 * DAY + 2 * H + 50 * MIN]
  ].map((c) => c.map((x) => D0 + x));
  for (let t = start; t < end; t += 5 * MIN) {
    const d = Math.floor((t - D0) / DAY),
      m = (t - D0 - d * DAY) / MIN;
    let g = 98 + (t > cut[1][0] ? 5 : 0);
    g += dawn(d) * Math.exp(-(((m - 390) / 75) ** 2));
    for (const dd of [d - 1, d])
      if (dd >= 0)
        MEALS.forEach(([at], i) => {
          const x = (t - D0 - dd * DAY) / MIN - at - 8;
          if (x > 0 && x < 400) g += amp[dd][i] * (x / 48) * Math.exp(1 - x / 48) - 10 * Math.exp(-(((x - 210) / 60) ** 2));
        });
    g -= low(d) * Math.exp(-(((m - 185) / 42) ** 2));
    ar = 0.9 * ar + (rnd() - 0.5) * 5;
    g += ar;
    if (!cut.some(([a, b]) => t >= a && t < b)) rows.push(stamp(t) + '-04:00,' + (mmol ? (g / 18.018).toFixed(1) : Math.round(g)));
  }
  return { carbs, rnd, csv: `Time of Glucose Reading [T=(local time) +/- (time zone offset)], Measurement(${mmol ? 'mmol/L' : 'mg/dL'})\n` + rows.join('\n') + '\n' };
}
// The committed example holds one minute, so the page draws no point and gives no risk. This is a night of seven hours, by formula.
function longNight(v, rnd) {
  const n = 84,
    t0 = v.recording.startEpochMs,
    bell = () => rnd() + rnd() + rnd() - 1.5,
    r1 = (x) => +x.toFixed(1),
    hms = (ms) => new Date(ms).toISOString().slice(11, 19);
  const epochs = Array.from({ length: n }, (_, i) => ({
    ...v.timeseries.epochs[0],
    tMin: i * 5,
    tMs: t0 + i * 5 * MIN,
    hr: r1(58 - 5 * Math.sin((Math.PI * i) / n) + 2 * bell()),
    rmssd: r1(38 * Math.exp(bell() * (0.1 + (0.3 * i) / n))),
    sdnn: r1(45 + 6 * bell()),
    beats: 285,
    coveredSec: 299.5
  }));
  const ganglior_events = [52, 131, 204, 263, 338, 391].map((m) => ({
    t: hms(t0 + m * MIN),
    tMs: t0 + m * MIN,
    impulse: 'autonomic_surge',
    node: 'ECGDex',
    conf: 0.8,
    sqi: 0.95,
    meta: { ampBpm: 14, periodSec: 20 }
  }));
  const recording = { ...v.recording, contentId: 'madeupnight0', computeEndMs: t0 + n * 5 * MIN, endEpochMs: t0 + n * 5 * MIN, durSec: n * 300, events: ganglior_events.length };
  const morphology = {
    intervals: { pr: 162, qrsDur: 94, qtcBazett: 456, stLevel: 20, pWaveResolved: true },
    twa: 12,
    qtcTrend: epochs.filter((_, i) => i % 6 === 0).map((e, i) => ({ tMin: e.tMin, qtc: Math.round(445 + 9 * Math.sin(i / 2) + 4 * bell()) }))
  };
  return {
    ...v,
    recording,
    morphology,
    ganglior_events,
    apnea: { cvhrIndex: 6.4, cvhrEvents: 45, cvhrHours: 7, surgeEscalationPct: 24 },
    hrvStability: null,
    timeseries: { ...v.timeseries, epochs, sleepStages: null, rr: null }
  };
}
export function make(put) {
  const { carbs, rnd, csv } = glucose(14);
  put('', 'cgm-14d.csv', csv);
  put('', 'cgm-1d.csv', glucose(1).csv);
  put('', 'cgm-60d.csv', glucose(60).csv);
  put('', 'cgm-mmol.csv', glucose(14, true).csv);
  put(
    '',
    'food-days.csv',
    'Date,Energy (kcal),Carbs (g),Fiber (g),Net Carbs (g),Sugars (g),Protein (g),Fat (g)\n' +
      carbs
        .slice(1, 14)
        .map((c, i) => {
          const net = Math.round(c.reduce((a, b) => a + b)),
            f = Math.round(18 + 16 * rnd());
          return [
            stamp(D0 + (i + 1) * DAY).slice(0, 10),
            1700 + Math.round(500 * rnd()),
            net + f,
            f,
            net,
            Math.round(net * (0.2 + 0.2 * rnd())),
            80 + Math.round(30 * rnd()),
            60 + Math.round(30 * rnd())
          ].join(',');
        })
        .join('\n') +
      '\n'
  );
  put(
    '',
    'food-servings.csv',
    'Date,Time,Group,Food Name,Energy (kcal),Carbs (g),Fiber (g),Net Carbs (g),Sugars (g),Protein (g),Fat (g)\n' +
      carbs
        .slice(1, 14)
        .flatMap((c, i) =>
          MEALS.map(([at, label], k) => [...stamp(D0 + (i + 1) * DAY + at * MIN, ' ').split(' '), label, 'made-up food', 600, Math.round(c[k]) + 6, 6, Math.round(c[k]), 12, 30, 22].join(','))
        )
        .join('\n') +
      '\n'
  );
  const heart = onNight(example('ecg-minute'), D0 + 10 * DAY + 23 * H);
  put('', 'ecgdex-1min.json', JSON.stringify(heart));
  put('', 'ecgdex-night.json', JSON.stringify(longNight(heart, rnd)));
  put('', 'junk.csv', 'not a glucose file\n');
  put('', 'other-app.json', JSON.stringify({ schema: { name: 'ganglior.node-export', node: 'OxyDex' } }));
  /* Gaps of the "absent" scene: 4 h out of day 3, 20 min out of day 5, day 8 absent, and rows with a word or no value. */
  const [head, ...rows] = csv.trimEnd().split('\n');
  const word = (i, v) => (i >= 900 && i < 903 ? 'Low' : i >= 1500 && i < 1503 ? 'High' : i >= 1800 && i < 1803 ? '' : v);
  const cut = (i) => (i >= 620 && i < 668) || (i >= 1250 && i < 1254) || (i >= 2016 && i < 2304);
  put(
    '',
    'cgm-gaps.csv',
    head +
      '\n' +
      rows
        .map((x, i) => (cut(i) ? null : x.replace(/,([^,]*)$/, (_, v) => ',' + word(i, v))))
        .filter((x) => x !== null)
        .join('\n') +
      '\n'
  );
  put('', 'cgm-3h.csv', head + '\n' + rows.slice(0, 36).join('\n') + '\n');
}
