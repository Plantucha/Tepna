// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// Input of the PulseDex scenes: beat intervals from a formula, and the Welltory file of the repository maker.
import { rand, repoMaker } from './shared.mjs';
// Made-up beats: breathing, slow waves and small noise from a fixed seed. `early` puts a premature beat in each third beat of the first 60 %, or of the share that it names.
function beats(seed, sec, { base = 960, early = false } = {}) {
  const r = rand(seed),
    out = [];
  let t = 0,
    k = 0;
  while (t < sec) {
    let ms = base + 35 * Math.sin(2 * Math.PI * 0.24 * t) + 30 * Math.sin(2 * Math.PI * 0.09 * t) + 60 * Math.sin((2 * Math.PI * t) / 5400) + 24 * (r() - 0.5);
    if (r() < 0.002 || (early && t < sec * (early === true ? 0.6 : early) && k % 3 === 0)) ms *= 0.66;
    out.push(Math.round(ms));
    t += ms / 1000;
    k++;
  }
  return out;
}
const at = (day, h, m) => Date.UTC(2026, 5, day, h, m, 0);
// One line for each beat with its stamp; `hole` is [second, length in seconds] of a dropout.
function rrText(rr, t0, hole, shift = 0) {
  let t = t0,
    lost = false;
  const l = ['Phone timestamp;RR-interval [ms]'];
  for (const x of rr) {
    t += x;
    if (hole && !lost && t - t0 > hole[0] * 1000) {
      t += hole[1] * 1000;
      lost = true;
    }
    l.push(`${new Date(t).toISOString().slice(0, 23)};${x + (shift ? (l.length % 5) - 2 : 0)}`);
  }
  return l.join('\n') + '\n';
}
export function make(put, work) {
  const NIGHT = 6.5 * 3600,
    name = (d, hm) => `Polar_H10_SYNTH001_202606${String(d).padStart(2, '0')}_${hm}00_RR.txt`;
  const one = beats(11, NIGHT);
  put('one', name(13, '2230'), rrText(one, at(13, 22, 30)));
  put('spot', name(14, '0710'), rrText(beats(12, 320, { base: 900 }), at(14, 7, 10)));
  put('gap', name(13, '2230'), rrText(one, at(13, 22, 30), [9000, 2400]));
  put('ectopic', name(13, '2230'), rrText(beats(13, NIGHT, { early: true }), at(13, 22, 30)));
  put('no-stamp', 'beats.txt', beats(14, 320).join('\n') + '\n');
  for (let d = 1; d <= 7; d++) put('days', name(d, '2230'), rrText(beats(20 + d, NIGHT * (d === 4 ? 0.5 : 1), { base: 930 + 12 * d }), at(d, 22, 30)));
  put('compare', 'Polar_Sense_SYNTH002_20260613_223000_PPI.txt', rrText(one, at(13, 22, 30), null, 1));
  // The scenes of the reasons: three hours each, so that a full take stays short.
  const T = at(13, 22, 30),
    SHORT = 3 * 3600,
    seams = 'phone_ts;idx;device_step_ms;phone_delta_ms;residual_ms;host_offset_ms;at_rel_ms\n';
  const HEAD = '# stream=hr rule=clock-seam bound_ms=60000 unit=ms basis=device-minus-host device_axis=device-clock\n',
    FINAL = '# final stream=hr seams=1\n';
  const side = name(13, '2230').replace('_RR', '_HRSEAMS'),
    night = rrText(beats(11, SHORT), T);
  // `runs` puts a run of `len` beats that no cleaner can correct after each `every` beats.
  const runs = (every, len) => beats(31, SHORT).map((x, i) => (i > every && i % every < len ? Math.round(x * (i % 2 ? 0.42 : 1.7)) : x));
  put('flat', name(13, '2230'), rrText(Array(8000).fill(900), T));
  put(
    'flat-window',
    name(13, '2230'),
    rrText(
      beats(32, SHORT).map((x, i) => (i > 1200 && i < 9800 ? 960 : x)),
      T
    )
  );
  put('runs', name(13, '2230'), rrText(runs(200, 40), T));
  put('seam', name(13, '2230'), night);
  put('seam', side, HEAD + seams + '2026-06-13T23:30:00.000;3700;120000.000;1000.0;119000.0;119000.0;3600000.0\n' + FINAL);
  put(
    'removed',
    'beats.txt',
    beats(15, 900)
      .flatMap((x, i) => [x, 0, 0])
      .join('\n') + '\n'
  );
  for (const d of [1, 2]) put('few-days', name(d, '2230'), rrText(beats(20 + d, SHORT), at(d, 22, 30)));
  put('few-days', name(4, '0710'), rrText(beats(12, 320, { base: 900 }), at(4, 7, 10)));
  put('welltory', 'welltory.csv', repoMaker(work, 'make-synthetic-inputs.mjs')('synthetic_hrvdex_welltory.csv'));
}
