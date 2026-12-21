#!/usr/bin/env node
/*
 * tools/o2ring-frame-cadence.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * IS THE O2RING'S ~1 Hz CADENCE A FIRMWARE CLOCK OR HOST BLE FRAMING? — measure, do not assume.
 *
 * Two streams carry a ~1 Hz beat, and they are NOT the same clock:
 *   · OXYLIVE (the live duration frames, logged in _PMDARRIVAL.csv) carries a DEVICE counter —
 *     `first_sensor_ns` = duration_s × 1e9 — that steps by EXACTLY 1.000 s (a dropped frame steps 2.000).
 *     That is a real firmware 1 Hz tick, and it sits beside a genuinely independent host arrival time.
 *   · PPG2W (_PPG2W.txt) has `sensor timestamp [ns] = 0` — NO device clock. Its per-sample host stamps
 *     are a ~10 ms interpolated ramp; the only 1 Hz structure is the frame RE-ANCHOR discontinuity every
 *     ~1 s, which is a BLE DELIVERY event, not a clock tick.
 *
 * So the firmware 1 Hz checkpoint is real but lives in the DURATION counter (which the onboard .dat also
 * uses); ppg2w can only be placed on that grid THROUGH the shared session, never by its own timestamps.
 * `independent` says whether the host arrival is a real second clock or was drawn from the device stamp.
 *
 * HOW `independent` IS DECIDED (Shrike 591 S1). It is the Clock Contract §7 test: a column whose
 * inter-sample deltas are ≥ CK_AXIS_DRAWN_SHARE one value was DRAWN and is never a clock. The share is
 * read out of `clock.js`, never retyped, and an unreadable declaration refuses. The old test was the
 * RANGE of host deltas (> 2 ms). One dropped frame put 1000 ms into that range, so a drawn column read
 * as a real clock. The share is taken over CLEAN intervals only, and the tool counts the rest:
 *   · a GAP is a device step above GAP_DEV_S (a missed frame steps 2.000 s);
 *   · a STEP is an interval where the host and the device disagree by more than SEAM_TOL_S;
 *   · a BREAK is a device step that is not positive (a repeated frame or a restart).
 *   An all-zero counter (seen on 2026-08-12: 673 frames, every counter 0) is all breaks, so the tick
 *   test reads `n/a`. The old code read 0.000 as an exact integer second and printed "REAL".
 *
 * WHY THE TWO-CLOCK TEST AND NOT `clock-seam.js` seamScan (Shrike 591 S2 named seamScan). seamScan
 * reads ONE column and classes a forward step that lands on a whole number of cadences as a dropout.
 * A host clock that jumps +3600 s on a 1000 ms cadence lands exactly on phase, so seamScan would call
 * it a dropout. The arrival leg has a second clock beside the host column, so it compares the two
 * columns and needs no phase argument. The ppg2w leg has no second clock, so it segments at a stated
 * bound (SEAM_TOL_S) and refuses a segment shorter than MIN_SEGMENT samples. A rate over no positive
 * span is a named refusal with `sampleHz: null`, never 0 Hz.
 *
 * Usage: node tools/o2ring-frame-cadence.mjs --arrival <_PMDARRIVAL.csv> [--ppg2w <_PPG2W.txt>]
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 */
import fs from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { readDeclaredNumber } from './ring-rate-cause.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** A device step above this is a GAP (missed frames), not a frame interval. A missed frame steps 2.000 s. */
export const GAP_DEV_S = 1.5;
/** Host and device disagree by more than this over one interval ⇒ a clock STEP or a delivery stall.
 *  Ten frame periods: real BLE delivery bunches frames by a few seconds, never by ten. */
export const SEAM_TOL_S = 10;
/** A ppg2w segment shorter than this carries no rate. */
export const MIN_SEGMENT = 3;

/** CK_AXIS_DRAWN_SHARE as `clock.js` declares it, or null when the declaration is unreadable. */
export function drawnShareFromClock(root = ROOT) {
  try {
    return readDeclaredNumber(fs.readFileSync(join(root, 'clock.js'), 'utf8'), 'CK_AXIS_DRAWN_SHARE');
  } catch {
    return null;
  }
}

/** Share of the most common value among `nums`, each rounded to the ms. PURE. null for an empty array. */
export function modalShare(numsMs) {
  if (!numsMs.length) return null;
  const tally = new Map();
  let top = 0;
  for (const x of numsMs) {
    const k = Math.round(x);
    const c = (tally.get(k) || 0) + 1; // absence-ok: a tally starts at zero
    tally.set(k, c);
    if (c > top) top = c;
  }
  return top / numsMs.length;
}

/** Parse a PSL/capture-host timestamp `YYYY-MM-DDTHH:MM:SS.mmm` → floating ms (Clock Contract §1). PURE. */
export function parseHostTs(s) {
  const m = /(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.(\d{3})/.exec(s || '');
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7]) : null;
}

/** Median/mean/sd/min/max of a numeric array. PURE. Returns null for an empty array. */
export function deltaStats(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mean = nums.reduce((p, c) => p + c, 0) / nums.length;
  const sd = Math.sqrt(nums.reduce((p, c) => p + (c - mean) ** 2, 0) / nums.length);
  return { n: nums.length, median: s[s.length >> 1], mean, sd, min: s[0], max: s[s.length - 1] };
}

/** Device counter vs host arrival for the OXYLIVE 1 Hz frames. PURE (takes parallel arrays).
 *  `drawnShare` is CK_AXIS_DRAWN_SHARE; the CLI reads it from clock.js. Without it `independent` is null. */
export function analyzeArrival(hostMs, devNs, drawnShare = null) {
  const hostD = [],
    devD = [];
  let gaps = 0,
    steps = 0,
    breaks = 0;
  for (let i = 1; i < hostMs.length; i++) {
    const h = (hostMs[i] - hostMs[i - 1]) / 1000;
    const d = (devNs[i] - devNs[i - 1]) / 1e9;
    if (!Number.isFinite(h) || !Number.isFinite(d) || d <= 0) {
      breaks++;
      continue;
    }
    devD.push(d); // a gap is still a device tick (2.000 s), so the tick test keeps it
    if (Math.abs(h - d) > SEAM_TOL_S) {
      steps++;
      continue;
    }
    if (d > GAP_DEV_S) {
      gaps++;
      continue;
    }
    hostD.push(h);
  }
  const hs = deltaStats(hostD);
  // spread is reported for the reader only; it does not decide `independent`
  const spreadMs = hs ? (hs.max - hs.min) * 1000 : null;
  const share = modalShare(hostD.map((x) => x * 1000));
  let independent = null,
    reason = null;
  if (!(typeof drawnShare === 'number' && drawnShare > 0 && drawnShare <= 1)) reason = 'CK_AXIS_DRAWN_SHARE unreadable — no drawn test';
  else if (share == null) reason = 'no clean interval — every interval was a gap, a step or a break';
  else independent = share < drawnShare;
  // fraction of device steps that are an EXACT integer second (1.000, 2.000 …) — the firmware-tick signature
  const devExact = devD.length ? devD.filter((d) => Math.abs(d - Math.round(d)) < 1e-6).length / devD.length : null;
  return {
    n: hostMs.length - 1,
    clean: hostD.length,
    gaps,
    steps,
    breaks,
    hostDelta: hs,
    devDelta: deltaStats(devD),
    spreadMs,
    modalShare: share,
    drawnShare,
    independent,
    reason,
    devExactFrac: devExact
  };
}

/** Frame-boundary rate from ppg2w per-sample host stamps: the re-anchor discontinuities. PURE.
 *  ⚠ A BOUNDARY IS VISIBLE ONLY IN TWO STAMP FORMS. Until 2026-12-21 the capture-host back-timed each
 *  `cmd 0x05` reply over a fixed 1 s while it polled about every 0.5 s, so every reply began behind the
 *  end of the one before: a backward step. Since then every record of a reply takes the reply's arrival
 *  (work thread of the fleet board, entry 18267), so the modal step is 0 and each boundary is the jump
 *  after a run of equal stamps. For one day the capture-host spread a reply over the time since the
 *  previous reply; that form leaves no mark at whole-millisecond resolution. So a stream with no
 *  backward step and no ties reports `boundaries: null` with a `boundaryReason`, never a count of 0
 *  that examined nothing.
 *  The stream is cut at every host step beyond SEAM_TOL_S (either sign); a segment shorter than
 *  MIN_SEGMENT samples is refused. Rates are intervals (not samples) over the summed spans of the
 *  accepted segments, so a short segment does not inflate the rate. With no
 *  positive span the result is a named refusal with null rates, never 0 Hz. null for fewer than 2 samples. */
export function frameBoundaryRate(sampleHostMs, tolMs = 3) {
  if (sampleHostMs.length < 2) return null;
  const segs = [];
  let start = 0;
  for (let i = 1; i <= sampleHostMs.length; i++) {
    if (i === sampleHostMs.length || Math.abs(sampleHostMs[i] - sampleHostMs[i - 1]) > SEAM_TOL_S * 1000) {
      segs.push(sampleHostMs.slice(start, i));
      start = i;
    }
  }
  const seams = segs.length - 1;
  const ok = segs.filter((g) => g.length >= MIN_SEGMENT);
  const refusedSegments = segs.length - ok.length;
  const d = [];
  for (const g of ok) for (let i = 1; i < g.length; i++) d.push(g[i] - g[i - 1]);
  let modal = null;
  if (d.length) {
    const hist = new Map();
    for (const x of d) hist.set(x, (hist.get(x) || 0) + 1); // absence-ok: a tally starts at zero
    modal = [...hist.entries()].sort((a, b) => b[1] - a[1])[0][0];
  }
  const marked = d.some((x) => x < 0) || modal === 0;
  const boundaryReason = modal == null || marked ? null : 'the stamps neither step back nor tie, so they carry no reply boundary';
  const anomalies = modal == null || !marked ? null : d.filter((x) => Math.abs(x - modal) >= tolMs).length;
  let spanS = 0,
    samples = 0,
    intervals = 0;
  for (const g of ok) {
    spanS += (g[g.length - 1] - g[0]) / 1000;
    samples += g.length;
    intervals += g.length - 1;
  }
  const base = { samples: sampleHostMs.length, segments: segs.length, seams, refusedSegments, samplesUsed: samples, modalMs: modal, boundaries: anomalies, boundaryReason };
  if (!(spanS > 0)) {
    const reason = ok.length ? 'every accepted segment has zero span — no duration to divide by' : `no segment holds ${MIN_SEGMENT} samples between host steps over ${SEAM_TOL_S} s — no rate`;
    return { ...base, spanS: null, sampleHz: null, boundaryHz: null, refused: true, reason };
  }
  return { ...base, spanS, sampleHz: intervals / spanS, boundaryHz: anomalies == null ? null : anomalies / spanS, refused: false, reason: null };
}

/** Read _PMDARRIVAL.csv → {hostMs[], devNs[]} for the OXYLIVE_DURATION_S rows. */
export function readArrival(path) {
  const L = fs.readFileSync(path, 'utf8').trim().split('\n').slice(1);
  const hostMs = [],
    devNs = [];
  for (const ln of L) {
    const p = ln.split(';');
    if (p.length < 4 || !/OXYLIVE_DURATION_S/.test(p[2])) continue;
    const h = parseHostTs(p[0]);
    const d = Number(p[3]);
    if (h != null && Number.isFinite(d)) {
      hostMs.push(h);
      devNs.push(d);
    }
  }
  return { hostMs, devNs };
}

/** Read _PPG2W.txt → per-sample host stamps (ms). */
export function readPpg2wHost(path) {
  const L = fs.readFileSync(path, 'utf8').trim().split('\n').slice(1);
  const out = [];
  for (const ln of L) {
    const h = parseHostTs(ln.split(';')[0]);
    if (h != null) out.push(h);
  }
  return out;
}

function fmtRatio(x) {
  return x == null ? 'n/a' : x.toFixed(3);
}

function fmt(s) {
  return s ? `n=${s.n} med=${s.median.toFixed(3)} mean=${s.mean.toFixed(3)} sd=${s.sd.toFixed(3)} [${s.min.toFixed(3)}, ${s.max.toFixed(3)}]` : '(none)';
}

/** The exit code that the CLI owes for an arrival analysis (Shrike 1086). An unreadable
 *  CK_AXIS_DRAWN_SHARE refuses with 2, as the header says, and so does a run with no clean interval. */
export function cadenceExitCode(a) {
  return a.independent == null ? 2 : 0;
}

function selftest() {
  let pass = 0,
    fail = 0;
  const ok = (nm, c, d = '') => {
    c ? (pass++, console.log(`  ok   ${nm}`)) : (fail++, console.log(`  FAIL ${nm}${d ? ' — ' + d : ''}`));
  };

  // deltaStats basics
  const st = deltaStats([1, 2, 3, 4, 5]);
  ok('deltaStats median/mean', st.median === 3 && st.mean === 3, JSON.stringify(st));
  ok('deltaStats empty → null', deltaStats([]) === null);

  // parseHostTs is Clock-Contract floating (getUTC round-trips)
  const t = parseHostTs('2026-08-13T21:31:35.339');
  ok('parseHostTs floating ms', new Date(t).getUTCHours() === 21 && new Date(t).getUTCMinutes() === 31, String(t));
  ok('parseHostTs rejects junk', parseHostTs('not a stamp') === null);

  // arrival: a clean 1 Hz device counter beside a JITTERED independent host clock
  const host = [0],
    dev = [0];
  const jit = [1002, 809, 1273, 998, 1050, 940, 1100, 1002]; // ms, real host jitter
  for (let i = 0; i < jit.length; i++) {
    host.push(host[host.length - 1] + jit[i]);
    dev.push(dev[dev.length - 1] + 1e9); // exact 1.000 s device steps
  }
  const SHARE = drawnShareFromClock();
  ok('CK_AXIS_DRAWN_SHARE is read from clock.js', SHARE === 0.67, String(SHARE));
  const a = analyzeArrival(host, dev, SHARE);
  ok('device counter reads exactly 1.000 s', a.devDelta.median === 1 && a.devExactFrac === 1, JSON.stringify(a.devDelta));
  ok('host jitter → independent=true', a.independent === true, `share ${a.modalShare}`);

  // the OPPOSITE control: a host column DRAWN from the device stamp (no jitter) → NOT independent
  const dhost = [0],
    ddev = [0];
  for (let i = 0; i < 8; i++) {
    dhost.push(dhost[dhost.length - 1] + 1000); // host == device, sub-ms spread
    ddev.push(ddev[ddev.length - 1] + 1e9);
  }
  ok('a drawn host column → independent=false', analyzeArrival(dhost, ddev, SHARE).independent === false);
  ok('no drawn share → independent null, with a reason', analyzeArrival(dhost, ddev, null).independent === null && /unreadable/.test(analyzeArrival(dhost, ddev, null).reason));

  // 591 S1 · the contract test is CONCENTRATION, not range: 8 of 9 deltas one value is drawn, even
  // with one 3 ms outlier that a > 2 ms range test reads as a second clock
  const oh = [0, 1000, 2000, 3000, 4000, 5003, 6003, 7003, 8003, 9003];
  const oa = analyzeArrival(
    oh,
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((x) => x * 1e9),
    SHARE
  );
  ok(
    '591 S1 · 89 % one delta + a 3 ms outlier → independent=false',
    oa.independent === false && oa.spreadMs > 2 && oa.modalShare > SHARE,
    JSON.stringify({ i: oa.independent, s: oa.modalShare, r: oa.spreadMs })
  );
  // 591 S1 · a drawn column with ONE missed frame stays drawn, and the gap is counted
  const gh = [0, 1000, 2000, 3000, 5000, 6000, 7000, 8000, 9000, 10000],
    gd = gh.map((x) => x * 1e6);
  const ga = analyzeArrival(gh, gd, SHARE);
  ok('591 S1 · drawn + one gap → independent=false', ga.independent === false, JSON.stringify({ i: ga.independent, s: ga.modalShare }));
  ok('591 S1 · the gap is counted, not folded into the host stats', ga.gaps === 1 && ga.clean === 8 && ga.hostDelta.max === 1, JSON.stringify(ga));

  // 591 S2 · a ±3600 s host step over an exact device counter is a STEP, excluded and counted
  const sdv = [0, 1, 2, 3, 4, 5].map((x) => x * 1e9);
  const fwd = analyzeArrival([0, 1000, 2000, 3602000, 3603000, 3604000], sdv, SHARE);
  const bwd = analyzeArrival([3600000, 3601000, 3602000, 2000, 3000, 4000], sdv, SHARE);
  ok('591 S2 · forward +3600 s step → steps 1, independent=false', fwd.steps === 1 && fwd.independent === false && fwd.hostDelta.max === 1, JSON.stringify(fwd));
  ok('591 S2 · backward −3600 s step → steps 1, independent=false', bwd.steps === 1 && bwd.independent === false && bwd.hostDelta.min === 1, JSON.stringify(bwd));
  // a counter restart is a break, not a negative interval in the stats
  const rb = analyzeArrival([0, 1000, 2000, 3000, 4000], [5e9, 6e9, 0, 1e9, 2e9], SHARE);
  ok('a device restart is a break', rb.breaks === 1 && rb.devDelta.min === 1, JSON.stringify(rb));
  const zero = analyzeArrival([0, 1000, 2000, 3000], [0, 0, 0, 0], SHARE);
  ok('an all-zero counter → exact-tick null, not 100 %', zero.devExactFrac === null && zero.breaks === 3 && zero.independent === null, JSON.stringify(zero));
  const none = analyzeArrival([0, 2000, 4000], [0, 2e9, 4e9], SHARE);
  ok('all gaps → independent null, with a reason', none.independent === null && /no clean interval/.test(none.reason), JSON.stringify(none));

  // a device counter that SKIPS a frame steps 2.000, still an exact tick
  const sh = [0, 1000, 2000, 3000],
    sd = [0, 1e9, 3e9, 4e9]; // second step is 2.000 s (dropped frame)
  const sa = analyzeArrival(sh, sd, SHARE);
  ok('a dropped frame is still an exact tick (2.000)', sa.devExactFrac === 1 && sa.devDelta.max === 2, JSON.stringify(sa.devDelta));

  // ppg2w frame boundaries, the fixed-span form: each reply is back-timed over 1 s at a 10 ms step and
  // polled every 0.5 s, so each reply starts 480 ms behind the end of the one before.
  // 505 intervals over 2.6 s → sampleHz ≈ 194; 5 boundaries over 2.6 s → boundaryHz ≈ 1.9
  const p = [1000];
  for (let s = 0; s < 5; s++) {
    for (let i = 0; i < 100; i++) p.push(p[p.length - 1] + 10); // 10 ms ramp, 100 samples
    p.push(p[p.length - 1] - 480); // the next reply starts behind
  }
  const fr = frameBoundaryRate(p);
  ok('ppg2w sample rate ≈ 194 Hz', Math.abs(fr.sampleHz - 505 / 2.6) < 1e-6, `${fr.sampleHz.toFixed(1)}`);
  ok('ppg2w frame boundaries ≈ 1.9 Hz', fr.boundaries === 5 && Math.abs(fr.boundaryHz - 5 / 2.6) < 1e-6 && fr.boundaryReason === null, JSON.stringify(fr));
  // the arrival-tie form: each reply of 100 rows takes its arrival, and the host polls every 0.5 s.
  // 499 intervals over 2.0 s → sampleHz ≈ 250 (the first reply has no measured span); 4 boundaries
  const tie = [];
  for (let s = 0; s < 5; s++) for (let i = 0; i < 100; i++) tie.push(1000 + s * 500);
  const ft = frameBoundaryRate(tie);
  ok('arrival ties → each jump after a run is a boundary', ft.boundaries === 4 && ft.modalMs === 0 && ft.boundaryReason === null && Math.abs(ft.boundaryHz - 2) < 1e-6, JSON.stringify(ft));
  // a forward re-anchor gap alone is no boundary evidence: the spread form has no backward step and no tie
  const fwd2 = [1000];
  for (let s = 0; s < 5; s++) {
    for (let i = 0; i < 100; i++) fwd2.push(fwd2[fwd2.length - 1] + 10);
    fwd2.push(fwd2[fwd2.length - 1] + 40);
  }
  const fo = frameBoundaryRate(fwd2);
  ok(
    'no backward step → boundaries null with the reason, the rate kept',
    fo.boundaries === null && fo.boundaryHz === null && /neither step back nor tie/.test(fo.boundaryReason) && Math.abs(fo.sampleHz - 100) < 5,
    JSON.stringify(fo)
  );
  // a PERFECT ramp (no re-anchor) reports no boundary count — the detector does not invent one, and
  // it does not report a 0 that examined nothing
  const flat = [];
  for (let i = 0; i < 500; i++) flat.push(1000 + i * 10);
  ok('a seamless ramp reports boundaries null, never 0', frameBoundaryRate(flat).boundaries === null);

  // 591 S2 · a host step inside the ppg2w span: segment, never a negative span, never 0 Hz
  const bw = [3600000, 3600010, 3600020, 3600030, 10, 20, 30, 40];
  const fb = frameBoundaryRate(bw);
  ok('591 S2 · backward ppg2w step → 2 segments, ~100 Hz, positive span', fb.seams === 1 && fb.spanS > 0 && Math.abs(fb.sampleHz - 100) < 1e-6 && fb.refused === false, JSON.stringify(fb));
  const fw = [10, 20, 30, 40, 3600050, 3600060, 3600070, 3600080];
  const ff = frameBoundaryRate(fw);
  ok('591 S2 · forward ppg2w step → the hour is not in the span', ff.seams === 1 && Math.abs(ff.spanS - 0.06) < 1e-9, JSON.stringify(ff));
  const sh2 = frameBoundaryRate([3600000, 3600010, 10, 20]);
  ok('591 S2 · segments under 3 samples → named refusal, null rates', sh2.refused === true && sh2.sampleHz === null && sh2.boundaryHz === null && /no segment/.test(sh2.reason), JSON.stringify(sh2));
  ok('591 F1 · fewer than 2 samples → null', frameBoundaryRate([]) === null && frameBoundaryRate([5]) === null);

  console.log(fail ? `\n${fail} FAILURE(S)` : `\n${pass} assertions — all green`);
  ok('1086 · an unreadable drawn share exits 2', cadenceExitCode(analyzeArrival(host, dev, null)) === 2);
  ok('1086 · a decided drawn test exits 0', cadenceExitCode(analyzeArrival(host, dev, SHARE)) === 0);
  ok('1086 · no clean interval exits 2', cadenceExitCode({ drawnShare: 0.67, independent: null }) === 2);
  return fail ? 1 : 0;
}

/** Read a file for the CLI, or exit 2 with one named sentence. */
function readOrExit(path, what) {
  try {
    return fs.readFileSync(path, 'utf8');
  } catch (e) {
    console.log(`  ${what} unreadable — ${e.code || e.message}: ${path}`);
    process.exit(2);
  }
}

if (isCliEntry(import.meta.url)) {
  refuseUnknownArgvOrExit(process.argv.slice(2), { valued: ['--arrival', '--ppg2w'], boolean: ['--selftest'] }, { tool: 'o2ring-frame-cadence' });
  if (process.argv.includes('--selftest')) process.exit(selftest());
  const arg = (k) => {
    const i = process.argv.indexOf(k);
    return i > 1 ? process.argv[i + 1] : null;
  };
  const arrP = arg('--arrival');
  if (!arrP) {
    console.log('usage: --arrival <_PMDARRIVAL.csv> [--ppg2w <_PPG2W.txt>]');
    process.exit(2);
  }
  readOrExit(arrP, '--arrival');
  const { hostMs, devNs } = readArrival(arrP);
  if (hostMs.length < 3) {
    console.log('  fewer than 3 OXYLIVE frames — nothing to measure');
    process.exit(1);
  }
  const share = drawnShareFromClock();
  const a = analyzeArrival(hostMs, devNs, share);
  console.log(`  OXYLIVE intervals : ${a.n}  clean ${a.clean} · gaps ${a.gaps} · steps ${a.steps} (host vs device > ${SEAM_TOL_S} s) · breaks ${a.breaks}`);
  console.log(`  OXYLIVE host Δs   : ${fmt(a.hostDelta)}  (clean intervals only)`);
  console.log(`  OXYLIVE device Δs : ${fmt(a.devDelta)}  exact-tick ${a.devExactFrac == null ? 'n/a' : (a.devExactFrac * 100).toFixed(1) + '%'}`);
  console.log(
    a.independent == null
      ? `  independent=UNKNOWN — ${a.reason}`
      : `  host modal share ${fmtRatio(a.modalShare)} vs drawn ${a.drawnShare} → independent=${a.independent}  (${a.independent ? 'a real second clock' : 'DRAWN from the device stamp — not a clock'}); spread ${a.spreadMs.toFixed(1)} ms`
  );
  console.log(
    a.devExactFrac == null
      ? '  ⇒ no positive device step — the firmware 1 Hz checkpoint is not examined.'
      : a.devExactFrac > 0.9
        ? '  ⇒ the firmware 1 Hz checkpoint is REAL — the duration counter ticks exact integer seconds.'
        : '  ⇒ the device counter does NOT tick clean seconds — no firmware 1 Hz checkpoint here.'
  );
  const p2wP = arg('--ppg2w');
  if (p2wP) {
    readOrExit(p2wP, '--ppg2w');
    const fr = frameBoundaryRate(readPpg2wHost(p2wP));
    if (!fr) {
      console.log('  --ppg2w carries fewer than 2 parseable host stamps — no rate');
      process.exit(2);
    }
    console.log(`\n  PPG2W : ${fr.samples} samples · ${fr.segments} segment(s), ${fr.seams} host step(s) over ${SEAM_TOL_S} s, ${fr.refusedSegments} short segment(s) refused`);
    if (fr.refused) {
      console.log(`  PPG2W rate refused — ${fr.reason}`);
      process.exit(2);
    }
    console.log(`  PPG2W : ${fr.samplesUsed} samples over ${fr.spanS.toFixed(1)} s → ${fr.sampleHz.toFixed(2)} Hz`);
    if (fr.boundaries == null) console.log(`  PPG2W frame boundaries : not measured — ${fr.boundaryReason}`);
    else console.log(`  PPG2W frame boundaries : ${fr.boundaries} → ${fr.boundaryHz.toFixed(3)} Hz (BLE delivery, host-observed — ppg2w carries no device clock)`);
  }
  process.exit(cadenceExitCode(a));
}
