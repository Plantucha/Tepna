#!/usr/bin/env node
/*
 * tools/tch-third-corner.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * THE O2RING AS A REAL THIRD CORNER — its own clock, not the host's.
 *
 * WHY. `_tchHat` marks a hat `pseudo` when any corner lacks per-sample device timing, and the
 * O2Ring has always been that corner: its PPG carries `sensor timestamp [ns] = 0` under a
 * `# timebase=host-disciplined` header. The conclusion drawn from that — "the O2Ring has no
 * clock" — is FALSE, and the device says so on its own screen. `OXYFRAME` carries `duration_s`,
 * a device-side counter, plus `ppg_n` per frame. Those two timestamp every raw PPG sample on
 * the RING's clock.
 *
 * ⚠ THE ACCOUNTING IS THE GUARD, AND IT MUST BE EXACT. `sum(ppg_n)` equalled the PPG row count
 * to the sample (3 240 245 on 2026-08-17). A reconstruction that merely looked plausible would
 * mis-timestamp every sample after the first dropped frame and no downstream check would see it,
 * so the sum is asserted before any timestamp is emitted — and it fails LOUD, never open.
 *
 * ⚠ FRAMES ARE A PREFIX OF THE ROWS, NOT A BIJECTION. Frames stop at the counter reset that ends
 * a session; the PPG file keeps its tail. Requiring equality rejects good nights (13 678 trailing
 * samples on 2026-08-17). Requiring `sum <= rows` and trimming is the honest form.
 *
 * ⚠ NEVER BUILD THE CORNER FROM `OXYFRAME.pr`. That is the ring's own SMOOTHED pulse rate and it
 * under-states σ exactly as the H10's `_HR.txt` does (CLAUDE.md §🎙️). Measured: `pr` yields
 * σ = 0.168 bpm and 75 % of the fusion weight — a number that is wrong in the direction that
 * makes it look authoritative. Beats come from the raw waveform or not at all.
 *
 * ⚠ WHAT THIS DOES NOT FIX — the finding that matters. Wiring the third corner does NOT rescue
 * the classic hat. With all three corners on genuine device clocks the solve STILL returns a
 * negative variance and still needs ρ ≈ 0.77 to close. The limit was never the timebase: three
 * sensors on one body measuring one heart have common-mode correlated errors, and that violates
 * TCH's founding assumption. So the `pseudo`/heuristic tier stands — and disciplining the O2Ring
 * waveform in CAPTURE would not upgrade it. Recorded here so nobody spends that work twice.
 *
 * Usage: node tools/tch-third-corner.mjs --ecg <H10_ECG.txt> --ppg <Verity_PPG.txt> \
 *                                        --oxyframe <O2_OXYFRAME.txt> --o2ppg <O2_PPG.txt>
 *        node tools/tch-third-corner.mjs --selftest
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 */
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dissentStampLine, dissentStampOf, signsOf } from './consensus-dissent-core.mjs';
import { printVerdict, undeclaredVerdict, verdictSample } from './verdict-undeclared.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
/* THE CLOCK CONTRACT PARSES EVERY STAMP (Shrike 718 S1). `Date.parse(stamp + 'Z')` declared a zone the
   file does not carry, and the contract bans `Date.parse` outright. `clock.js` reads the components as
   written and returns null on a stamp it cannot read, so an absent stamp stays visible. */
const DexClock = require(join(ROOT, 'clock.js'));
/** Phone stamp → floating wall-clock seconds, or null. */
export function hostSecOf(raw) {
  const r = DexClock.parseTimestamp(String(raw == null ? '' : raw).trim());
  return r && Number.isFinite(r.tMs) ? r.tMs / 1000 : null;
}
/* A ring stall over this many seconds splits the ring axis into segments (Shrike 718 S1). */
export const STALL_SEC = 2.0;

/**
 * Parse OXYFRAME into the frame sequence that carries the ring's own clock.
 * Stops at the counter reset that ends a session — a decreasing `duration_s` is not a wrap.
 * @returns {Array<{dev:number,n:number,st:number,host:number}>}
 */
export function parseFrames(text) {
  const L = text.split('\n');
  const hdr = L[0].split(';');
  const iD = hdr.indexOf('duration_s'),
    iN = hdr.indexOf('ppg_n'),
    iS = hdr.indexOf('ppg_dur_step');
  if (iD < 0 || iN < 0) return [];
  const out = [];
  let prev = null;
  for (let i = 1; i < L.length; i++) {
    const p = L[i].split(';');
    if (p.length <= iN) continue;
    const d = Number(p[iD]),
      n = Number(p[iN]);
    const host = hostSecOf(p[0]);
    if (!Number.isFinite(d) || !Number.isFinite(n) || n <= 0) continue;
    if (prev !== null && d < prev) break; // counter reset ⇒ session end
    prev = d;
    let st = iS >= 0 ? Number(p[iS]) : 1;
    if (!Number.isFinite(st) || st <= 0) st = 1;
    out.push({ dev: d, n, st, host });
  }
  return out;
}

/**
 * Per-sample device time for every raw PPG sample. PURE — exported for the gate.
 * @returns {{ok:true,devT:Float64Array,used:number,trimmed:number,fsHz:number,stalls:Array}
 *          |{ok:false,reason:string}}
 */
export function deviceAxis(frames, sampleCount) {
  if (!frames || !frames.length) return { ok: false, reason: 'no frames' };
  const unstamped = frames.filter((f) => f.host == null).length;
  if (unstamped) return { ok: false, reason: `${unstamped} frame(s) carry no parseable Phone timestamp, so the ring segment cannot be placed on the shared axis` };
  const total = frames.reduce((a, f) => a + f.n, 0);
  // Frames are a PREFIX of the rows (see header). Exceeding them is a real inconsistency.
  if (total > sampleCount + 5) return { ok: false, reason: `frame sum ${total} EXCEEDS ppg rows ${sampleCount}` };
  const devT = new Float64Array(total);
  let k = 0;
  for (const f of frames) for (let j = 0; j < f.n; j++, k++) devT[k] = f.dev + (j / f.n) * f.st;
  /* THE LAG IS READ, NOT ONLY COUNTED (Shrike 718 S1). A stall is the host advancing while the ring's
     counter does not, so every sample after it sits `lostSec` early on one whole-night anchor. The axis
     is split at each stall. Inside a segment the RING's counter sets the time; the host stamp only
     places the segment's first frame, which is what the two Polar corners get from their anchor row.
     `driftSec` is the host-minus-device lag across each segment, printed and never applied. */
  const stalls = [];
  const segs = [{ k0: 0, dev0: frames[0].dev, host0: frames[0].host, driftSec: 0 }];
  let k1 = frames[0].n;
  for (let i = 1; i < frames.length; i++) {
    const lag = frames[i].host - frames[i - 1].host - (frames[i].dev - frames[i - 1].dev);
    if (Math.abs(lag) > STALL_SEC) {
      if (lag > 0) stalls.push({ atDev: frames[i].dev, lostSec: lag });
      segs.push({ k0: k1, dev0: frames[i].dev, host0: frames[i].host, driftSec: 0 });
    } else {
      const g = segs[segs.length - 1];
      g.driftSec = frames[i].host - g.host0 - (frames[i].dev - g.dev0);
    }
    k1 += frames[i].n;
  }
  const maxDriftSec = segs.reduce((a, g) => Math.max(a, Math.abs(g.driftSec)), 0);
  const hostT = new Float64Array(total);
  for (let s = 0; s < segs.length; s++) {
    const end = s + 1 < segs.length ? segs[s + 1].k0 : total;
    for (let j = segs[s].k0; j < end; j++) hostT[j] = segs[s].host0 + (devT[j] - segs[s].dev0);
  }
  const fsHz = frames.reduce((a, f) => a + f.n / f.st, 0) / frames.length;
  return { ok: true, devT, hostT, segments: segs.length, maxDriftSec, used: total, trimmed: sampleCount - total, fsHz, stalls };
}

/** Beat times (device seconds) → per-minute mean HR, keyed by minute on a shared timeline. */
export function beatsToMinuteHr(beats, t0, shiftSec) {
  const bin = new Map();
  for (let i = 1; i < beats.length; i++) {
    const rr = beats[i] - beats[i - 1];
    if (rr < 0.3 || rr > 2.0) continue;
    const m = Math.floor((beats[i] - t0 + shiftSec) / 60);
    if (!bin.has(m)) bin.set(m, []);
    bin.get(m).push(60 / rr);
  }
  const out = [];
  for (const [m, v] of [...bin.entries()].sort((a, b) => a[0] - b[0])) if (v.length >= 20) out.push({ tMin: m, v: v.reduce((a, b) => a + b, 0) / v.length });
  return out;
}

function realm() {
  const DB = require(join(ROOT, 'tools', 'build-core.js'));
  const noop = () => {};
  const ctx = { console: { log: noop, warn: noop, error: noop }, setTimeout, clearTimeout };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  ctx.self = ctx;
  vm.createContext(ctx);
  for (const f of ['kernel-constants.js', 'clock.js', 'dex-export.js', 'ecgdex-dsp.js', 'ppgdex-dsp.js', 'integrator-tch.js'])
    vm.runInContext(DB.classicify(fs.readFileSync(join(ROOT, f), 'utf8')), ctx, { filename: f });
  return ctx;
}

/* AN EMPTY CELL IS ABSENT, NEVER 0 (Shrike 718 S3, §∅). `Number('')` is 0 and 0 is finite, so an empty
   value cell became a sample. A short row was skipped, which moved every later sample one slot against
   the `ppg_n` accounting. Each data row now keeps its slot. A row without a finite value reads null and
   is counted, and `main` refuses a night with an absent sample inside the framed prefix. */
export function parsePpgValues(text) {
  const L = text.split('\n').map((l) => l.replace(/\r$/, ''));
  while (L.length && L[L.length - 1] === '') L.pop();
  let s = 0;
  while (s < L.length && (L[s].startsWith('#') || L[s].startsWith('Phone'))) s++;
  const vals = [];
  let absent = 0,
    firstAbsent = null;
  for (let i = s; i < L.length; i++) {
    const p = L[i].split(';');
    const cell = p.length >= 3 ? p[2].trim() : '';
    const v = cell === '' ? null : Number(cell);
    if (v === null || !Number.isFinite(v)) {
      absent++;
      if (firstAbsent === null) firstAbsent = vals.length;
      vals.push(null);
    } else vals.push(v);
  }
  return { vals, absent, firstAbsent };
}

/* THE ANCHOR ROW CARRIES BOTH CLOCKS (Shrike 718 F1). The old shift paired this row's host stamp with
   the corner's FIRST BEAT, so each corner's minute 0 began at a different physical second. The row's
   own `sensor timestamp [ns]` is the device time that the host stamp names. */
export function anchorOf(text) {
  const nl = text.indexOf('\n');
  const end = text.indexOf('\n', nl + 1);
  const p = text
    .slice(nl + 1, end < 0 ? undefined : end)
    .replace(/\r$/, '')
    .split(';');
  const host = hostSecOf(p[0]);
  const ns = p.length > 1 && p[1].trim() !== '' ? Number(p[1]) : NaN;
  return host != null && Number.isFinite(ns) ? { host, dev: ns / 1e9 } : null;
}

/** One corner's beats on the shared minute axis: the anchor's device time is minute-0's origin. */
export function placeCorner(beats, anchor, T0) {
  return beatsToMinuteHr(beats, anchor.dev, anchor.host - T0);
}

function selftest() {
  let pass = 0,
    fail = 0;
  const ok = (name, cond, extra) => {
    if (cond) {
      pass++;
      console.log(`  ✓ ${name}`);
    } else {
      fail++;
      console.log(`  ✗ ${name}${extra ? ' — ' + extra : ''}`);
    }
  };
  console.log('tch-third-corner selftest');

  // planted frames: 3 frames of 100 samples, 1 device-second each
  const frames = [
    { dev: 10, n: 100, st: 1, host: 1000 },
    { dev: 11, n: 100, st: 1, host: 1001 },
    { dev: 12, n: 100, st: 1, host: 1002 }
  ];
  const a = deviceAxis(frames, 300);
  ok('exact accounting accepted', a.ok === true, a.reason);
  ok('emits one timestamp per sample', a.used === 300, 'used=' + a.used);
  ok('first sample sits on its frame', a.devT[0] === 10);
  ok('samples advance INSIDE a frame', Math.abs(a.devT[50] - 10.5) < 1e-9, String(a.devT[50]));
  ok('frame boundary is exact', Math.abs(a.devT[100] - 11) < 1e-9, String(a.devT[100]));
  ok(
    'axis is monotonic',
    a.devT.every((v, i) => i === 0 || v >= a.devT[i - 1])
  );

  // a PREFIX of the rows must be accepted and reported, not rejected
  const pre = deviceAxis(frames, 340);
  ok('frames as a prefix are accepted', pre.ok === true, pre.reason);
  ok('the tail is reported as trimmed', pre.trimmed === 40, 'trimmed=' + pre.trimmed);

  // frames claiming MORE samples than exist is a real inconsistency and must fail closed
  const over = deviceAxis(frames, 100);
  ok('frames exceeding rows FAIL closed', over.ok === false && /EXCEEDS/.test(over.reason), over.reason);
  ok('empty frame list fails closed', deviceAxis([], 10).ok === false);

  // a planted stall must be found, and its size reported
  const st = deviceAxis(
    [
      { dev: 10, n: 10, st: 1, host: 1000 },
      { dev: 11, n: 10, st: 1, host: 1041 } // host +41 s, counter +1 s ⇒ 40 s lost
    ],
    20
  );
  ok('planted stall detected', st.stalls.length === 1, 'n=' + st.stalls.length);
  ok('stall size recovered', st.stalls.length === 1 && Math.abs(st.stalls[0].lostSec - 40) < 1e-6);
  // and a healthy pair must NOT report one — a detector that always fires is not a detector
  const nost = deviceAxis(
    [
      { dev: 10, n: 10, st: 1, host: 1000 },
      { dev: 11, n: 10, st: 1, host: 1001 }
    ],
    20
  );
  ok('healthy frames report NO stall', nost.stalls.length === 0, 'n=' + nost.stalls.length);

  // parseFrames must stop at the counter reset
  const txt = 'Phone timestamp;duration_s;ppg_n;ppg_dur_step\n' + '2026-08-17T21:00:00.000;10;100;1\n' + '2026-08-17T21:00:01.000;11;100;1\n' + '2026-08-17T21:00:02.000;0;100;1\n';
  ok('parseFrames stops at the counter reset', parseFrames(txt).length === 2, String(parseFrames(txt).length));

  // minute binning keys off the SHIFT, so two corners can share a timeline
  const beats = [];
  for (let i = 0; i < 200; i++) beats.push(i * 1.0);
  const m0 = beatsToMinuteHr(beats, 0, 0);
  const m5 = beatsToMinuteHr(beats, 0, 300);
  ok('shift moves the minute index', m5.length && m0.length && m5[0].tMin === m0[0].tMin + 5);

  /* 718 S1 — the Clock Contract reads the phone stamp: components as written, null when unreadable. */
  const pf = parseFrames('Phone timestamp;duration_s;ppg_n\n2026-08-17T21:00:00.500;10;100\nnot a stamp;11;100\n');
  ok('718 S1 · a phone stamp reads as floating wall-clock seconds', pf.length === 2 && pf[0].host === Date.UTC(2026, 7, 17, 21, 0, 0, 500) / 1000, String(pf[0] && pf[0].host));
  ok('718 S1 · an unreadable stamp is null, never a fabricated instant', pf.length === 2 && pf[1].host === null);
  ok('718 S1 · a frame without a stamp refuses the axis', deviceAxis(pf, 200).ok === false && /no parseable Phone timestamp/.test(deviceAxis(pf, 200).reason));
  /* 718 S1 — a stall splits the axis, and the segment after it starts at its own frame's host stamp. */
  const seg = deviceAxis(
    [
      { dev: 10, n: 10, st: 1, host: 1000 },
      { dev: 11, n: 10, st: 1, host: 1041 }
    ],
    20
  );
  ok('718 S1 · a stall splits the ring axis into two segments', seg.segments === 2, 'segments=' + seg.segments);
  ok(
    '718 S1 · a sample after the stall sits on its own frame on the shared axis',
    Math.abs(seg.hostT[15] - 1041.5) < 1e-9 && Math.abs(seg.hostT[5] - 1000.5) < 1e-9,
    seg.hostT[15] + ' ' + seg.hostT[5]
  );
  const one = deviceAxis(
    [
      { dev: 10, n: 10, st: 1, host: 1000 },
      { dev: 11, n: 10, st: 1, host: 1001.5 }
    ],
    20
  );
  ok(
    '718 S1 · a lag under the stall bound keeps one segment and reports its drift',
    one.segments === 1 && Math.abs(one.maxDriftSec - 0.5) < 1e-9 && Math.abs(one.hostT[15] - 1001.5) < 1e-9,
    one.segments + ' ' + one.maxDriftSec
  );
  /* 718 S3 — an empty cell and a short row each keep their slot and read null. */
  const pv = parsePpgValues('Phone timestamp;sensor timestamp [ns];ppg\na;0;5\nb;0;\nc;0\nd;0;7\n');
  ok('718 S3 · an empty value cell is absent, never 0', pv.vals[1] === null && pv.absent === 2, JSON.stringify(pv));
  ok('718 S3 · a short row keeps its slot, so a later sample does not move', pv.vals.length === 4 && pv.vals[3] === 7 && pv.firstAbsent === 1, JSON.stringify(pv.vals));
  ok('718 S3 · a clean file reports no absence', parsePpgValues('Phone;x;ppg\na;0;1\nb;0;2\n').absent === 0);
  /* 718 F1 — two corners place one physical second in one minute, whatever their first beat. */
  const phys = [];
  for (let t = 0; t < 120; t += 1) phys.push(t);
  for (let t = 120; t < 300; t += 0.5) phys.push(t);
  const cA = placeCorner(
    phys.map((t) => 100 + t),
    { host: 1000, dev: 100 },
    1000
  );
  const cB = placeCorner(
    phys.filter((t) => t >= 30).map((t) => 5000 + t),
    { host: 1000, dev: 5000 },
    1000
  );
  const at = (c, m) => (c.find((x) => x.tMin === m) || {}).v;
  ok('718 F1 · a corner whose first beat is late still bins on the shared minute edge', at(cA, 1) !== undefined && Math.abs(at(cA, 1) - at(cB, 1)) < 1e-9, at(cA, 1) + ' vs ' + at(cB, 1));
  ok('718 F1 · ANTI-VACUITY · the two minutes either side of the rate change differ', Math.abs(at(cA, 1) - at(cA, 2)) > 10);
  const anc = anchorOf('Phone timestamp;sensor timestamp [ns];x\n2026-08-17T21:00:00.000;5000000000000;1\n');
  ok('718 F1 · the anchor pairs the row host stamp with the same row sensor time', !!anc && anc.dev === 5000 && anc.host === Date.UTC(2026, 7, 17, 21) / 1000, JSON.stringify(anc));
  ok('718 F1 · an anchor row without a sensor time is null', anchorOf('h\n2026-08-17T21:00:00.000;;1\n') === null);

  if (fail === 0) console.log(`\n✓ all ${pass} selftests passed`);
  else console.log(`\n✗ selftest — ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

const argv = process.argv;
const arg = (k) => {
  const i = argv.indexOf(k);
  return i > 0 ? argv[i + 1] : null;
};

/* VERDICT-CONTRACT §3b — the hat's σ per corner never had a pre-stated band (one-night numbers are on
   record), so the object is UNKNOWN by design with the σ / weights / method in `result`; `--verdict-sample`
   is what the adoption gate reads. */
if (argv.includes('--verdict-sample')) {
  console.log(JSON.stringify(verdictSample('tools/tch-third-corner.mjs'), null, 1));
  process.exit(0);
}
if (argv.includes('--selftest')) selftest();
else {
  const ecg = arg('--ecg'),
    vppg = arg('--ppg'),
    oxy = arg('--oxyframe'),
    o2p = arg('--o2ppg');
  if (!ecg || !vppg || !oxy || !o2p) {
    console.log('usage: --ecg <H10_ECG> --ppg <Verity_PPG> --oxyframe <O2_OXYFRAME> --o2ppg <O2_PPG>');
    process.exit(2);
  }
  const ctx = realm();
  const { h10Beats, verityBeats } = await import(join(ROOT, 'tools', 'beat-leg-closure.mjs'));

  console.log('INPUT VALIDATION — a corner that is empty must fail loudly, never silently');
  const frames = parseFrames(fs.readFileSync(oxy, 'utf8'));
  const ppg = parsePpgValues(fs.readFileSync(o2p, 'utf8'));
  const vals = ppg.vals;
  const ax = deviceAxis(frames, vals.length);
  if (!ax.ok) {
    console.log('  O2Ring  FAIL: ' + ax.reason);
    process.exit(1);
  }
  if (ppg.firstAbsent !== null && ppg.firstAbsent < ax.used) {
    console.log(
      '  O2Ring  FAIL: %d PPG row(s) carry no value, the first at data row %d inside the framed prefix — a beat detector over a filled gap reads a fabricated sample',
      ppg.absent,
      ppg.firstAbsent + 1
    );
    process.exit(1);
  }
  const det = ctx.PPGDSP.detectChannel(Float64Array.from(vals.slice(0, ax.used)), ax.fsHz);
  const idx = det && (det.feet && det.feet.length ? det.feet : det.peaks);
  if (!idx || !idx.length) {
    console.log('  O2Ring  FAIL: no beats detected');
    process.exit(1);
  }
  const o2Beats = Array.from(idx).map((i) => ax.hostT[Math.min(ax.hostT.length - 1, Math.round(i))]);
  console.log(
    '  O2Ring  samples=%d (trimmed %d post-reset) frames=%d fs=%s Hz beats=%d stalls=%d segments=%d max in-segment host−device drift=%s s',
    ax.used,
    ax.trimmed,
    frames.length,
    ax.fsHz.toFixed(2),
    o2Beats.length,
    ax.stalls.length,
    ax.segments,
    ax.maxDriftSec.toFixed(3)
  );
  const hb = h10Beats(ecg, ctx);
  if (!hb || hb.length < 500) {
    console.log('  H10     FAIL: beats=' + (hb ? hb.length : 0));
    process.exit(1);
  }
  console.log('  H10     beats=%d span=%s min', hb.length, ((hb[hb.length - 1] - hb[0]) / 60).toFixed(1));
  /* The Verity corner's polarity stamp, printed beside its beat count: #4330 wired the consensus pass
     into this leg and re-measured nothing already published, so a hat figure has to say whether the
     stream behind it was corrected (row 2026-11-04-pat-figures-were-published-under-the-overruled-polarity). */
  const vPol = {};
  const vb = verityBeats(vppg, ctx, vPol);
  if (!vb || vb.length < 500) {
    console.log('  Verity  FAIL: beats=' + (vb ? vb.length : 0));
    process.exit(1);
  }
  console.log('  Verity  beats=%d span=%s min', vb.length, ((vb[vb.length - 1] - vb[0]) / 60).toFixed(1));
  console.log(dissentStampLine(vPol, vPol.signs));
  /* ∅ The O2Ring corner carries ONE optical channel, so there is no majority to read and no pass to
     apply. The shape is COMPUTED from that one channel's sign rather than written as prose, so it
     reads `alone` and never a silent unanimous. */
  console.log('  O2Ring' + dissentStampLine(dissentStampOf(signsOf([det]), 0), signsOf([det])));

  const aE = anchorOf(fs.readFileSync(ecg, 'utf8')),
    aV = anchorOf(fs.readFileSync(vppg, 'utf8'));
  if (!aE || !aV) {
    console.log('  anchor FAIL: the %s first data row carries no parseable Phone timestamp and sensor timestamp, so the corner cannot be placed', !aE ? 'H10' : 'Verity');
    process.exit(1);
  }
  const T0 = Math.max(aE.host, aV.host, frames[0].host);
  const A = placeCorner(hb, aE, T0);
  const B = placeCorner(vb, aV, T0);
  /* The ring's beats are already on the shared axis: `hostT` placed each segment by its first frame. */
  const C = beatsToMinuteHr(o2Beats, T0, 0);
  const key = (s) => new Map(s.map((p) => [p.tMin, p.v]));
  const mA = key(A),
    mB = key(B),
    mC = key(C);
  const common = [...mA.keys()].filter((k) => mB.has(k) && mC.has(k) && k >= 0).sort((x, y) => x - y);
  console.log('\nCOMMON MINUTES across all three = %d', common.length);
  if (common.length < 30) {
    console.log('  too few for a hat');
    process.exit(1);
  }
  const mk = (m) => common.map((k) => m.get(k));
  const r = ctx.IntegratorTCH.threeCorneredHat(mk(mA), mk(mB), mk(mC), { labels: ['H10', 'Verity', 'O2Ring'] });
  console.log('\nTHREE-CORNERED HAT — O2Ring on its OWN clock');
  if (!r.ok) {
    console.log('  ' + r.reason);
    process.exit(1);
  }
  for (const k of ['H10', 'Verity', 'O2Ring']) console.log(`  σ ${k.padEnd(7)} ${r.sigma[k].toFixed(3).padStart(7)} bpm   weight ${r.weights[k].toFixed(3)}`);
  console.log('  method=%s  rho=%s  negativeVariance=%s  culprit=%s', r.method, r.rho, r.negative, r.culprit);
  /* The object — UNKNOWN, one night: σ per corner, weights, method, the negative-variance flag verbatim.
     Population = common minutes the hat solved over; eligible = the minutes any corner produced. */
  printVerdict(
    undeclaredVerdict({
      tool: 'tools/tch-third-corner.mjs',
      stat: {
        label: 'three-cornered hat σ per corner (bpm), O2Ring on its own clock, one night',
        sigmaBpm: { H10: +r.sigma.H10.toFixed(3), Verity: +r.sigma.Verity.toFixed(3), O2Ring: +r.sigma.O2Ring.toFixed(3) },
        weights: r.weights,
        method: r.method,
        rho: r.rho,
        negativeVariance: !!r.negative,
        culprit: r.culprit == null ? null : r.culprit,
        commonMinutes: common.length,
        ringSegments: ax.segments,
        ringMaxDriftSec: +ax.maxDriftSec.toFixed(3)
      },
      population: { checked: common.length, eligible: new Set([...mA.keys(), ...mB.keys(), ...mC.keys()].filter((k) => k >= 0)).size },
      evidence: [ecg, vppg, oxy, o2p]
    })
  );
  if (r.negative)
    console.log(
      '\n  ⚠ NEGATIVE VARIANCE with three real device clocks — the classic hat still fails.\n' +
        '    The limit is common-mode correlation between sensors on one body, NOT the timebase,\n' +
        '    so `pseudo`/heuristic stands and capture-side timing work would not upgrade it.'
    );
}
