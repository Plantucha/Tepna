// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// Input of the PpgDex scenes: light-pulse files of the repository generator, and files changed from them.
import { createRequire } from 'node:module';
import path from 'node:path';
import { REPO } from './shared.mjs';
export function make(put) {
  const S = createRequire(path.join(REPO, 'package.json'))('./synth-gen.js');
  const Y = S.SYNTH || (S.masterTimeline ? S : globalThis.SYNTH);
  const make = (day, ahi, rmssd, min) => {
    const tl = Y.masterTimeline({ n: 1, date: '2026-01-' + day, bed: [2026, 1, +day, 22, 30], durSec: 27000, ahi, cpap: false, gluc: 'flat', rmssd, rsaGain: 1.6, story: 'made up' }, 424242 + +day);
    const win = { startRel: 1800, lenSec: min * 60 };
    return { tl, win, pre: 'Polar_Sense_SYNTH001_' + Y.fmt14(tl.t0Ms + 1800e3) };
  };
  const ppg = (m) => Y.renderPPG(m.tl, m.win),
    rows = (t, f) =>
      t
        .split('\n')
        .map((l, i, a) => (i && l ? f(l.split(';'), i, a.length) : l))
        .filter((l) => l !== null)
        .join('\n');
  const A = make('10', 8, 34, 90),
    a = ppg(A);
  put('one', A.pre + '_PPG.txt', a);
  put('one', A.pre + '_ACC.txt', Y.renderXYZ(A.tl, A.win, 'ACC'));
  put('one', A.pre + '_GYRO.txt', Y.renderXYZ(A.tl, A.win, 'GYRO'));
  put('one', A.pre + '_PPI.txt', Y.renderPPI(A.tl, A.win, false));
  const B = make('10', 8, 34, 40),
    b = ppg(B),
    N = b.split('\n').length;
  put('bare', B.pre + '_PPG.txt', b);
  put(
    'nostamp',
    'made_up_SYNTH_PPG.txt',
    rows(b, (c) => ['', ...c.slice(1)].join(';'))
  );
  put(
    'flat',
    B.pre + '_PPG.txt',
    rows(b, (c, i) => (i > N * 0.4 && i < N * 0.6 ? [c[0], c[1], '-490000', '-481000', '-491000', c[5]].join(';') : c.join(';')))
  );
  put(
    'hole',
    B.pre + '_PPG.txt',
    rows(b, (c, i) => (i > N * 0.4 && i < N * 0.6 ? null : c.join(';')))
  );
  const later = (s) => {
    const t = Date.parse(s + 'Z') + 600000;
    return new Date(t).toISOString().replace('Z', '');
  };
  put(
    'seam',
    B.pre + '_PPG.txt',
    rows(b, (c, i) => (i > N / 2 ? [later(c[0]), ...c.slice(1)].join(';') : c.join(';')))
  );
  const C = make('10', 8, 34, 3);
  put('short', C.pre + '_PPG.txt', ppg(C));
  for (const [d, h, r] of [
    ['11', 4, 30],
    ['12', 12, 42],
    ['13', 25, 26],
    ['14', 8, 38],
    ['15', 3, 33]
  ]) {
    const D = make(d, h, r, 30);
    put('days', D.pre + '_PPG.txt', ppg(D));
  }
}
