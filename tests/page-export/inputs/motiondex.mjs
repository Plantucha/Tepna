// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// Input of the MotionDex scenes: movement streams by formula, with fixed seeds.
const rnd = (a) => () => {
  a |= 0;
  a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const iso = (ms) => new Date(ms).toISOString().replace('Z', ''),
  stamp = (ms) => iso(ms).slice(0, 19).replace(/[-:]/g, '').replace('T', '_');
const POS = { back: [0, 0, 1000], left: [1000, 0, 0], right: [-1000, 0, 0], front: [0, 0, -1000], up: [0, -1000, 0] };
const PLAN = ['back', 'left', 'back', 'right', 'front', 'up'];
/** One stream. o: { t0, min, fs, kind, seed, chest, still, drop:[a,b], late:[at, ms], stamps, plan } */
function stream(o) {
  const r = rnd(o.seed),
    g = () => (r() + r() + r() + r() - 2) * 0.9,
    N = Math.round(o.min * 60 * o.fs),
    plan = o.plan || PLAN,
    seg = (o.min * 60) / plan.length;
  const unit = { ACC: 'mg', GYRO: 'dps', MAGN: 'G' }[o.kind],
    out = [`Phone timestamp;sensor timestamp [ns];X [${unit}];Y [${unit}];Z [${unit}]`];
  let ns = 599616000000000000n;
  const d = BigInt(Math.round(1e9 / o.fs));
  for (let i = 0; i < N; i++, ns += d) {
    const s = i / o.fs,
      f = i / N;
    if (o.drop && f >= o.drop[0] && f < o.drop[1]) continue;
    const p = POS[plan[Math.min(plan.length - 1, Math.floor(s / seg))]];
    const turn = s % seg < 8 && s > seg,
      twitch = s % 400 < 5,
      move = !o.still && (turn || twitch),
      stop = !o.still && s % 900 > 600 && s % 900 < 625,
      b = o.chest && !stop ? Math.sin((2 * Math.PI * s * 14) / 60) * 25 : 0;
    let v;
    if (o.kind === 'ACC') v = o.still ? p : p.map((c, k) => Math.round(c + g() * (move ? 300 : 3) + (k === 2 ? b : b * 0.3)));
    else if (o.kind === 'GYRO') v = p.map(() => (o.still ? 0 : g() * (move ? 60 : 0.6)).toFixed(5));
    else v = p.map((c) => (c / 2500 + g() * 0.004).toFixed(6));
    const ms = o.t0 + Math.round(s * 1000) + (o.late && f >= o.late[0] ? o.late[1] : 0);
    out.push((o.stamps === false ? '' : iso(ms)) + ';' + (o.stamps === false ? '' : ns) + ';' + v.join(';'));
  }
  return out.join('\n') + '\n';
}
const T = Date.UTC(2026, 0, 10, 23, 0),
  wrist = (t) => 'Polar_Sense_SYNTH001_' + stamp(t),
  chest = (t) => 'Polar_H10_SYNTH002_' + stamp(t);
const W = { t0: T, min: 90, fs: 52, seed: 11 },
  H = { t0: T, min: 90, fs: 50, seed: 21, chest: true, kind: 'ACC' };
export function make(put) {
  put('one', wrist(T) + '_ACC.txt', stream({ ...W, kind: 'ACC' }));
  put('one', wrist(T) + '_GYRO.txt', stream({ ...W, kind: 'GYRO', seed: 12 }));
  put('one', wrist(T) + '_MAGN.txt', stream({ ...W, fs: 20, kind: 'MAGN', seed: 13 }));
  put('one', chest(T) + '_ACC.txt', stream(H));
  const b = { ...W, min: 40, kind: 'ACC' },
    h = { ...H, min: 40 };
  put('wrist', wrist(T) + '_ACC.txt', stream(b));
  put('chest', chest(T) + '_ACC.txt', stream(h));
  put('short', wrist(T) + '_ACC.txt', stream({ ...b, min: 2 }));
  put('short', chest(T) + '_ACC.txt', stream({ ...h, min: 2 }));
  put('nostamp', 'Polar_Sense_madeup_ACC.txt', stream({ ...b, stamps: false }));
  put('nostamp', 'Polar_H10_madeup_ACC.txt', stream({ ...h, stamps: false }));
  put('still', wrist(T) + '_ACC.txt', stream({ ...b, still: true }));
  put('still', chest(T) + '_ACC.txt', stream({ ...h, still: true }));
  put('hole', wrist(T) + '_ACC.txt', stream({ ...b, drop: [0.4, 0.6] }));
  put('hole', chest(T) + '_ACC.txt', stream({ ...h, drop: [0.4, 0.6] }));
  put('seam', wrist(T) + '_ACC.txt', stream({ ...b, late: [0.5, 600000] }));
  put('seam', chest(T) + '_ACC.txt', stream({ ...h, late: [0.5, 600000] }));
  for (const [i, plan] of [['back', 'left'], ['back', 'right', 'back'], ['left', 'front'], ['back']].entries()) {
    const t = T + i * 864e5;
    put('day' + (i + 1), wrist(t) + '_ACC.txt', stream({ ...b, t0: t, min: 30, seed: 31 + i, plan }));
    put('day' + (i + 1), chest(t) + '_ACC.txt', stream({ ...h, t0: t, min: 30, seed: 41 + i, plan }));
  }
  put('long', wrist(T) + '_ACC.txt', stream({ ...W, kind: 'ACC', min: 26 * 60, fs: 10, seed: 51 }));
}
