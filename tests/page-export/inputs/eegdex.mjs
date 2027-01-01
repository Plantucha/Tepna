// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
// Input of the EEGDex scenes: nights that the engine of the app draws, as EDF files. A change of that engine can move these files.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import { REPO, repoMaker } from './shared.mjs';
const B = createRequire(path.join(REPO, 'tools/x.mjs'))('./build-core.js');
const sb = { console, setTimeout, clearTimeout };
sb.window = sb.self = sb.globalThis = sb;
const ctx = vm.createContext(sb);
ctx.__DEX_NAMESPACED__ = true;
const no = () => {},
  el = () => ({
    style: {},
    dataset: {},
    classList: { add: no, remove: no, toggle: no, contains: () => false },
    setAttribute: no,
    removeAttribute: no,
    getAttribute: () => null,
    appendChild: no,
    append: no,
    removeChild: no,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: no
  });
sb.document = { ...el(), getElementById: () => null, createElement: el, createTextNode: () => ({}), head: el(), body: el(), documentElement: el(), readyState: 'complete' };
for (const f of ['kernel-constants.js', 'signal-frame.js', 'dex-export.js', 'metric-registry.js', 'codegen/generated/eegdex-registry.js', 'cpapdex-edf.js', 'eegdex-dsp.js'])
  vm.runInContext(B.classicify(fs.readFileSync(path.join(REPO, f), 'utf8')), ctx, { filename: f });
const D = ctx.EEGDSP,
  FS = 100;
/* An absent sample (NaN) in a file with whole records: an EDF+D file leaves out each record that holds one. */
function edf(sigs, o = {}) {
  const gaps = o.gaps,
    labels = sigs.map((s) => s.label).concat(gaps ? ['EDF Annotations'] : []),
    ns = labels.length,
    ANN = 20;
  const sec = Math.floor(sigs[0].x.length / FS),
    keep = [];
  for (let r = 0; r < sec; r++) {
    let ok = true;
    if (gaps)
      for (let i = 0; i < FS; i++)
        if (!Number.isFinite(sigs[0].x[r * FS + i])) {
          ok = false;
          break;
        }
    if (ok) keep.push(r);
  }
  const head = 256 * (ns + 1),
    rec = sigs.length * FS * 2 + (gaps ? ANN * 2 : 0),
    b = Buffer.alloc(head + rec * keep.length, 0x20);
  let p = 0;
  const put = (v, n) => {
      b.write(String(v).slice(0, n).padEnd(n), p, 'latin1');
      p += n;
    },
    each = (n, f) => labels.forEach((l, i) => put(f(l, i, l === 'EDF Annotations'), n));
  put('0', 8);
  put('X X X X', 80);
  put('Startdate 01-JAN-2026 X X X', 80);
  put(o.date || '01.01.26', 8);
  put(o.time || '23.00.00', 8);
  put(head, 8);
  put(gaps ? 'EDF+D' : 'EDF+C', 44);
  put(o.declared || keep.length, 8);
  put(1, 8);
  put(ns, 4);
  each(16, (l) => l);
  each(80, () => '');
  each(8, (l, i, a) => (a ? '' : (sigs[i].dim ?? 'uV')));
  each(8, (l, i, a) => (a ? -1 : -3276.8));
  each(8, (l, i, a) => (a ? 1 : 3276.7));
  each(8, () => -32768);
  each(8, () => 32767);
  each(80, () => '');
  each(8, (l, i, a) => (a ? ANN : FS));
  each(32, () => '');
  for (const r of keep) {
    for (const s of sigs)
      for (let i = 0; i < FS; i++) {
        const v = s.x[r * FS + i];
        b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round((Number.isFinite(v) ? v : 0) * 10))), p);
        p += 2;
      }
    if (gaps) {
      b.fill(0, p, p + ANN * 2);
      b.write(`+${r}\x14\x14\0`, p, 'latin1');
      p += ANN * 2;
    }
  }
  if (p !== b.length) throw Error('the size of the file is wrong');
  return b;
}
const night = (h, o = {}) => D.genOvernight({ hz: FS, durSec: h * 3600, scenario: 'clean', seed: 31, t0Ms: Date.UTC(2026, 0, 1, 23), ...o }),
  c4 = (g) => ({ label: 'EEG C4-A1', x: g.samples });
export function make(put, work) {
  const two = night(3),
    third = night(3, { seed: 77, onsetSec: 1500 });
  put('one', 'madeup.edf', edf([c4(two)]));
  put(
    'many',
    'madeup.edf',
    edf([
      { label: 'EEG Fpz-Cz', x: third.samples },
      { label: 'EEG Pz-Oz', x: two.samples }
    ])
  );
  const hole = night(3, { scenario: 'artefactual' });
  put('hole', 'madeup.edf', edf([c4(hole)], { gaps: true }));
  put('flat', 'madeup.edf', edf([c4(hole)])); // the same night with 0 in place of the gap
  const s20 = night(1 / 3);
  put('short', 'madeup.edf', edf([c4(s20)]));
  put('nostamp', 'madeup.edf', edf([c4(two)], { date: 'xx.xx.xx' }));
  put('nounit', 'madeup.edf', edf([{ ...c4(two), dim: '' }]));
  const whole = edf([c4(two)]);
  put('cut', 'madeup.edf', whole.subarray(0, 512 + 200 * 7000 + 90));
  put('noeeg', 'madeup.edf', edf([{ label: 'ECG', x: s20.samples }]));
  put('tiny', 'madeup.edf', edf([{ label: 'EEG C4-A1', x: two.samples.subarray(0, 4500) }]));
  put('awake', 'madeup.edf', edf([c4(night(2, { onsetSec: 7200 }))])); // no sleep in the plan
  put('long', 'madeup.edf', edf([c4(night(8, { scenario: 'artefactual', seed: 5 }))]));
  put('muse', 'synthetic_eegdex_frames_RAW.txt', repoMaker(work, 'make-synthetic-raw-frames.mjs')('synthetic_eegdex_frames_RAW.txt'));
  const cutUp = Float32Array.from(two.samples);
  for (const [a, b] of [
    [120, 190],
    [5400, 5520]
  ])
    cutUp.fill(NaN, a * FS, b * FS);
  put('gaps', 'madeup.edf', edf([{ label: 'EEG C4-A1', x: cutUp }], { gaps: true })); // one gap before sleep and one after
  put('hour', 'madeup.edf', edf([c4(night(1))]));
  put('little', 'madeup.edf', edf([c4(night(2, { onsetSec: 4800 }))])); // less than one hour of sleep
}
