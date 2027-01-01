// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// Input of the CPAPDex scenes: device files of the repository maker, two flow files by formula, and files changed from them.
import { exampleBytes, repoMaker } from './shared.mjs';
const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
function onDate(buf, day) {
  // move an EDF+ file to another June 2026 evening: header date and recording field
  const b = Buffer.from(buf),
    dd = String(day).padStart(2, '0');
  b.write(`${dd}.06.26`, 168, 'latin1');
  b.write(`${dd}-${MON[5]}-2026`, 98, 'latin1');
  return b;
}
function onTime(buf, clock) {
  // the same file with another start time, 'hh.mm.ss'
  const b = Buffer.from(buf);
  b.write(clock, 176, 'latin1');
  return b;
}
function setSamples(buf, label, fn) {
  // rewrite one signal of an EDF file: fn(second, value) gives the new value
  const b = Buffer.from(buf),
    num = (o, n) => parseFloat(b.toString('latin1', o, o + n)),
    ns = num(252, 4),
    nrec = num(236, 8),
    dur = num(244, 8),
    h = num(184, 8);
  const field = (off, w, i) => 256 + ns * off + w * i,
    spr = [...Array(ns).keys()].map((i) => num(field(216, 8, i), 8));
  const i = [...Array(ns).keys()].find((k) => b.toString('latin1', field(0, 16, k), field(0, 16, k) + 16).trim() === label);
  if (i === undefined) throw Error('no signal ' + label);
  const [pl, ph, dl, dh] = [104, 112, 120, 128].map((o) => num(field(o, 8, i), 8)),
    k = (ph - pl) / (dh - dl),
    rec = 2 * spr.reduce((x, y) => x + y, 0),
    at = 2 * spr.slice(0, i).reduce((x, y) => x + y, 0);
  for (let r = 0; r < nrec; r++)
    for (let j = 0; j < spr[i]; j++) {
      const o = h + r * rec + at + 2 * j,
        v = pl + (b.readInt16LE(o) - dl) * k;
      b.writeInt16LE(Math.max(dl, Math.min(dh, Math.round(dl + (fn(r * dur + (j * dur) / spr[i], v) - pl) / k))), o);
    }
  return b;
}
function newText(buf, from, to) {
  // rename the first event of one text; both texts have one length
  const b = Buffer.from(buf),
    i = b.indexOf(from, 0, 'latin1');
  if (i < 0 || from.length !== to.length) throw Error('no event text ' + from);
  b.write(to, i, 'latin1');
  return b;
}
// absolute wall-clock flow, L/s — quasi-periodic (≈15 bpm + a harmonic), so alignment is phase-sensitive
const flow = (t) => 0.5 * Math.sin((2 * Math.PI * t) / 4) + 0.15 * Math.sin((2 * Math.PI * t) / 1.7);

/* One flow or pressure channel in records of 1 s. `sample(t)` gives the physical value at the second t of the file. */
function oneChannel({ note, clock, label, dim, pmin, pmax, dmin, dmax, hz, records, sample }) {
  const b = Buffer.alloc(512 + hz * 2 * records, 0x20);
  let p = 0;
  const put = (v, n) => {
    b.write(String(v).slice(0, n), p, 'latin1');
    p += n;
  };
  for (const [v, n] of [
    ['0', 8],
    ['X X X X', 80],
    ['Startdate 13-JUN-2026 SYNTH ' + note, 80],
    ['13.06.26', 8],
    [clock, 8],
    [512, 8],
    ['EDF+C', 44],
    [records, 8],
    [1, 8],
    [1, 4]
  ])
    put(v, n);
  for (const [v, n] of [
    [label, 16],
    ['', 80],
    [dim, 8],
    [pmin, 8],
    [pmax, 8],
    [dmin, 8],
    [dmax, 8],
    ['', 80],
    [hz, 8],
    ['', 32]
  ])
    put(v, n);
  const gain = (pmax - pmin) / (dmax - dmin);
  for (let r = 0; r < records; r++) for (let i = 0; i < hz; i++, p += 2) b.writeInt16LE(Math.max(dmin, Math.min(dmax, Math.round((sample(r + i / hz, r) - pmin) / gain + dmin))), p);
  return b;
}
export function make(put, work) {
  const file = repoMaker(work, 'make-synthetic-edf.mjs');
  const ALL = ['BRP', 'PLD', 'SA2', 'EVE', 'CSL'];
  const src = Object.fromEntries(ALL.map((k) => [k, file(`20260613_231433_${k}.edf`)]));
  const night = (sc, day, kinds) => kinds.forEach((k) => put(sc, `202606${String(day).padStart(2, '0')}_231433_${k}.edf`, onDate(src[k], day)));
  night('one', 13, ['BRP', 'PLD', 'SA2', 'EVE', 'CSL']);
  night('no-oximeter', 13, ['BRP', 'PLD', 'EVE', 'CSL']);
  night('flow-only', 13, ['BRP']);
  night('cut', 13, ['PLD', 'SA2', 'EVE', 'CSL']);
  put('cut', '20260613_231433_BRP.edf', src.BRP.subarray(0, Math.floor(src.BRP.length / 2)));
  for (let d = 1; d <= 8; d++) night('eight', d, d === 4 ? ['BRP', 'PLD', 'CSL'] : ['BRP', 'PLD', 'SA2', 'EVE', 'CSL']);
  // Ten minutes with the mask on, then ten minutes with the mask off.
  const mask = { note: 'MASKOFF-TWIN', clock: '22.00.00', dmin: -32768, dmax: 32767, records: 1200 };
  put(
    'mask-off',
    '20260613_220000_BRP.edf',
    oneChannel({ ...mask, label: 'Flow.40ms', dim: 'L/s', pmin: -2, pmax: 3, hz: 25, sample: (t, r) => (r < 600 ? 0.5 * Math.sin((2 * Math.PI * t) / 4) : 0) })
  );
  put('mask-off', '20260613_220000_PLD.edf', oneChannel({ ...mask, label: 'MaskPress.2s', dim: 'cmH2O', pmin: 0, pmax: 25, hz: 1, sample: (_, r) => (r < 600 ? 10 : 0) }));
  // One flow in two files: the card starts 159 s before the live file and reads 0.2 % lower.
  const wall = 23 * 3600 + 52 * 60 + 42;
  const twin = (clock, from, amp) =>
    oneChannel({ note: 'PIN-TWIN', clock, label: 'Flow.40ms', dim: 'L/s', pmin: -2, pmax: 3, dmin: -1000, dmax: 1500, hz: 25, records: 1800, sample: (t) => amp * flow(from + t) });
  put('compare-live', '20260613_235242_BRP.edf', twin('23.52.42', wall, 1));
  put('compare-sd', '20260613_235003_BRP.edf', twin('23.50.03', wall - 159, 0.998));
  // "counts": a fast fall and a change of level in the oxygen, a stretch with the mask off over one event, and
  // one event text that the app does not know. "copies": two copies of one night, the second 30 minutes later.
  const off = (t) => t >= 4200 && t < 4800,
    zero = (t, v) => (off(t) ? 0 : v);
  const oxy = (t, v) => (t >= 3000 && t < 3030 ? 80 : t >= 8000 ? Math.max(88, v - (t - 8000) / 8) : v);
  const c = { ...src, SA2: setSamples(src.SA2, 'SpO2.1s', oxy), EVE: newText(src.EVE, 'Hypopnea', 'Unlisted'), BRP: setSamples(src.BRP, 'Flow.40ms', zero) };
  c.PLD = ['Press.2s', 'EprPress.2s', 'Leak.2s', 'RespRate.2s', 'TidVol.2s', 'MinVent.2s'].reduce((b, l) => setSamples(b, l, zero), src.PLD);
  for (const k of ['BRP', 'PLD', 'SA2', 'EVE', 'CSL']) put('counts', `20260613_231433_${k}.edf`, c[k]);
  for (const k of ['BRP', 'PLD', 'EVE']) {
    put('copies', `20260613_231433_${k}.edf`, src[k]);
    put('copies', `20260613_234433_${k}.edf`, onTime(src[k], '23.44.33'));
  }
  for (const k of ALL) {
    // The second session starts at 02:14:33 of the next day, and its oxygen is the changed one.
    const b = onTime(k === 'SA2' ? c.SA2 : src[k], '02.14.33');
    b.write('14.06.26', 168, 'latin1');
    b.write('14-JUN-2026', 98, 'latin1');
    put('two-sessions', `20260613_231433_${k}.edf`, src[k]);
    put('two-sessions', `20260614_021433_${k}.edf`, b);
  }
  // The exports of two other apps. The one of ECGDex is moved to the evening of the night "one".
  for (const n of ['oxydex', 'ecgdex']) put('with-export', `${n}.json`, exampleBytes(n === 'oxydex' ? 'oxy-short' : 'ecg-short'));
}
