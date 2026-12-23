/*
 * tools/ppg-motion-gate-still-nights.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * THE REFUSAL TEST OF THE PPGDEX MOTION GATE REPAIR (board #19528 item L2, ruling #19566).
 *
 * The gate of `analyzeMotion` reads the SIZE of the ACC vector. A shake across gravity moves the size
 * by a small amount, so the gate does not see it. The candidate repair reads the three-axis difference
 * from the slow baseline of each axis. The same change failed on noise in a second node, so the repair
 * owes one test before it goes in the node: three still real nights must keep `motionRejectedPct`.
 *
 * ONE READ. The lines below are constants of this file, and the board holds its SHA-256 before the run.
 * A line that moves after the run moves the hash.
 *
 *   --selftest   made-up input only: the selection rule over made-up path lists, the two patch sites,
 *                the plant that the repair must see and a made-up still record that it must keep.
 *   --count      names and sizes only (board #20655): the count of files after each step of the rule.
 *                It opens no file and prints no name.
 *   --run        the one read. It runs the self-test first and refuses when a leg fails.
 *
 * THE FIRST RUN SELECTED NO NIGHT (board #20642). The rule read the 17 names of the window of the
 * list, and the root holds one Verity PPG file of those nights. Two changes of the RULE followed, and
 * no change of a line: the names are now the corpus-wide names of the same tracked list, and the lower
 * size limit is 200 MB, because a smaller file cannot hold the 4 h of the still line.
 *
 * THE OUTPUT OF --run IS STATUS WORDS. It prints no value of a night, no file name and no night name.
 * A child process folds one night under one gate and gives its numbers to the parent on a pipe. The
 * parent compares them against the lines and prints the words.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const require_ = createRequire(import.meta.url);

/* ── THE LINES ─────────────────────────────────────────────────────────────────────────────────── */
const NIGHT_COUNT = 3; // the word of the owner covers three nights
const NIGHT_LIST = 'analysis/tri_device_nights.json'; // tracked
const NIGHT_LIST_KEY = 'corpus'; // the names at result.corpus.nights
const PPG_MIN_BYTES = 200e6; // a smaller file cannot hold the 4 h of the still line (about 330 MB for a night, tools/trio-batch.mjs:847)
const PPG_MAX_BYTES = 500e6; // one string must hold the file
const COMPANION_MAX_SEC = 120; // an ACC file starts within this of its PPG file
const STILL_MAX_PCT = 5.0; // a still night: the gate of main rejects at most this share of beats
const STILL_MIN_SEC = 4 * 3600; // and the record holds at least four hours
const KEEP_MAX_POINTS = 1.0; // the repair keeps a night when the share moves by at most this
const PLANT_MIN_PCT = 90; // the repair must reject at least this share of the plant
const PLANT_BASE_MAX_PCT = 10; // and the gate of main must reject at most this share of it
const DSP_FILE = 'ppgdex-dsp.js';
const DSP_SHA256 = 'dd810fb1e7f54f89e11d8d2cfd022899860e25e63244bc1e34afed27b7c20291';

/* ── THE CANDIDATE REPAIR, AS TWO EXACT REPLACEMENTS ON THE NODE SOURCE ────────────────────────── */
const PATCH = [
  {
    find: '      const base = movavg(Float32Array.from(mags), w);\n',
    put:
      '      const base = movavg(Float32Array.from(mags), w);\n' +
      '      const _l2bx = movavg(Float32Array.from(accRows, (r) => r.x), w);\n' +
      '      const _l2by = movavg(Float32Array.from(accRows, (r) => r.y), w);\n' +
      '      const _l2bz = movavg(Float32Array.from(accRows, (r) => r.z), w);\n'
  },
  {
    find: 'v: Math.abs(mags[i] - base[i]) }));',
    put: 'v: Math.hypot(r.x - _l2bx[i], r.y - _l2by[i], r.z - _l2bz[i]) }));'
  }
];

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

/** PURE. The node source under one gate. Each replacement must match exactly one site. */
function dspSource(text, gate) {
  if (gate === 'main') return text;
  let out = text;
  for (const p of PATCH) {
    const n = out.split(p.find).length - 1;
    if (n !== 1) throw new Error('patch site matched ' + n + ' times, expected 1');
    out = out.replace(p.find, () => p.put);
  }
  return out;
}

function realm(dspText) {
  const DexBuild = require_('./build-core.js');
  const { PPG_REALM } = require_('./realm-manifest.js');
  const noop = () => {};
  const el = () => ({
    style: {},
    dataset: {},
    textContent: '',
    innerHTML: '',
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    setAttribute: noop,
    removeAttribute: noop,
    getAttribute: () => null,
    appendChild: noop,
    append: noop,
    removeChild: noop,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: noop,
    removeEventListener: noop
  });
  const store = new Map();
  const sb = {
    document: {
      getElementById: () => null,
      createElement: el,
      createTextNode: () => ({}),
      querySelector: () => null,
      querySelectorAll: () => [],
      head: el(),
      body: el(),
      documentElement: el(),
      addEventListener: noop,
      readyState: 'complete'
    },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => void store.set(k, String(v)),
      removeItem: (k) => void store.delete(k),
      clear: () => store.clear()
    },
    console: { log: noop, warn: noop, error: noop, info: noop, debug: noop },
    setTimeout,
    clearTimeout
  };
  sb.window = sb;
  sb.self = sb;
  sb.globalThis = sb;
  const ctx = vm.createContext(sb);
  ctx.__DEX_NAMESPACED__ = true;
  for (const f of PPG_REALM) {
    const src = f === DSP_FILE ? dspText : fs.readFileSync(path.join(REPO, f), 'utf8');
    vm.runInContext(DexBuild.classicify(src), ctx, { filename: f });
  }
  return ctx;
}

/** One record under one gate. `texts` = { ppg, ppgRuns?, acc, accRuns?, gyro?, magn? }. */
function fold(dspText, gate, texts) {
  const ctx = realm(dspSource(dspText, gate));
  const DSP = ctx.PPGDSP;
  const rec = texts.ppgRuns ? DSP.parsePPG(texts.ppg, { runsText: texts.ppgRuns }) : DSP.parsePPG(texts.ppg);
  rec.acc = texts.accRuns ? DSP.parseSensorXYZ(texts.acc, { runsText: texts.accRuns }) : DSP.parseSensorXYZ(texts.acc);
  rec.gyro = texts.gyro ? DSP.parseSensorXYZ(texts.gyro) : null;
  rec.magn = texts.magn ? DSP.parseSensorXYZ(texts.magn) : null;
  const r = DSP.analyze(rec);
  return {
    pct: r.motionRejectedPct == null ? null : r.motionRejectedPct,
    durSec: Number.isFinite(rec.durSec) ? rec.durSec : null,
    nBeats: Number.isFinite(r.nBeats) ? r.nBeats : null
  };
}

/* ── THE RULE THAT SELECTS THE NIGHTS — NAMES AND SIZES ONLY ───────────────────────────────────── */
const RE_PSL = /^Polar_Sense_([0-9A-Fa-f]+)_(\d{8})_(\d{6})_([A-Z]+)\.txt$/;
const RE_BOX = /^Polar_VeritySense_([0-9A-Fa-f]+)_(\d{14})_([A-Z0-9]+)\.txt$/;

/** PURE. A file name → { dev, t0, stream } | null. The stamp is floating wall-clock ms (Clock Contract). */
function parseName(name) {
  let dev = null;
  let s = null;
  let stream = null;
  let m = RE_PSL.exec(name);
  if (m) {
    dev = m[1].toUpperCase();
    s = m[2] + m[3];
    stream = m[4];
  } else if ((m = RE_BOX.exec(name))) {
    dev = m[1].toUpperCase();
    s = m[2];
    stream = m[3] === 'MAG' ? 'MAGN' : m[3];
  }
  if (!dev) return null;
  const n = (a, b) => Number(s.slice(a, b));
  const [Y, M, D, h, mi, se] = [n(0, 4), n(4, 6), n(6, 8), n(8, 10), n(10, 12), n(12, 14)];
  if (M < 1 || M > 12 || D < 1 || D > 31 || h > 23 || mi > 59 || se > 59) return null;
  const t0 = Date.UTC(Y, M - 1, D, h, mi, se);
  if (new Date(t0).getUTCDate() !== D) return null;
  return { dev, t0, stream };
}

/** The night names of the tracked list. The corpus-wide names, not the 17 of the window: see the header. */
function nightList() {
  return JSON.parse(fs.readFileSync(path.join(REPO, NIGHT_LIST), 'utf8')).result[NIGHT_LIST_KEY].nights;
}

/** PURE. The night of (start − 12 h), the rule of the trio fold. */
function nightKeyOf(tMs) {
  return new Date(tMs - 12 * 3600e3).toISOString().slice(0, 10);
}

/**
 * PURE. `files` = [{ name, dir, bytes, superseded }], `nights` = the allowed night names.
 * Returns up to NIGHT_COUNT picks, the newest night first. It reads no content.
 *   1. A file with a `.superseded` marker beside it is out.
 *   2. Of two files with one name, the larger stays; on equal size, the first directory by name.
 *   3. A PPG file counts when its size is inside [PPG_MIN_BYTES, PPG_MAX_BYTES].
 *   4. Its ACC file has the same device and the same directory, and the nearest start inside
 *      COMPANION_MAX_SEC. A PPG file with no ACC file does not count.
 *   5. A night gives its largest PPG file that counts. On equal size, the earlier start.
 *   6. The nights are the newest NIGHT_COUNT names of the list that give a file.
 */
function selectNights(files, nights) {
  const byName = new Map();
  for (const f of files) {
    if (f.superseded) continue;
    const p = parseName(f.name);
    if (!p) continue;
    const cur = byName.get(f.name);
    const rec = { ...f, ...p };
    if (!cur || rec.bytes > cur.bytes || (rec.bytes === cur.bytes && rec.dir < cur.dir)) byName.set(f.name, rec);
  }
  const all = [...byName.values()];
  const nearest = (ppg, stream) => {
    let best = null;
    for (const c of all) {
      if (c.stream !== stream || c.dev !== ppg.dev || c.dir !== ppg.dir) continue;
      const d = Math.abs(c.t0 - ppg.t0);
      if (d > COMPANION_MAX_SEC * 1000) continue;
      if (!best || d < Math.abs(best.t0 - ppg.t0) || (d === Math.abs(best.t0 - ppg.t0) && c.name < best.name)) best = c;
    }
    return best;
  };
  const allowed = new Set(nights);
  const perNight = new Map();
  for (const f of all) {
    if (f.stream !== 'PPG' || f.bytes < PPG_MIN_BYTES || f.bytes > PPG_MAX_BYTES) continue;
    const night = nightKeyOf(f.t0);
    if (!allowed.has(night)) continue;
    const acc = nearest(f, 'ACC');
    if (!acc) continue;
    const cur = perNight.get(night);
    if (!cur || f.bytes > cur.ppg.bytes || (f.bytes === cur.ppg.bytes && f.t0 < cur.ppg.t0)) {
      perNight.set(night, { night, ppg: f, acc, gyro: nearest(f, 'GYRO'), magn: nearest(f, 'MAGN'), ppgRuns: nearest(f, 'PPGRUNS'), accRuns: nearest(f, 'ACCRUNS') });
    }
  }
  return [...perNight.values()].sort((a, b) => (a.night < b.night ? 1 : -1)).slice(0, NIGHT_COUNT);
}

/**
 * PURE. The words of the run, from the two folds of each night.
 *   UNEXAMINED  fewer than NIGHT_COUNT nights, a fold that gave no share, or a night that is not still.
 *               The test could not look. There is no second run and no other night.
 *   REFUSED     a still night moved by more than KEEP_MAX_POINTS. The repair does not go in the node.
 *   KEEPS       each of the NIGHT_COUNT still nights stayed inside KEEP_MAX_POINTS.
 */
function decide(rows) {
  if (rows.length < NIGHT_COUNT) return { word: 'UNEXAMINED', why: 'fewer than ' + NIGHT_COUNT + ' nights selected', examined: 0 };
  let examined = 0;
  let moved = 0;
  for (const r of rows) {
    const b = r.main;
    const c = r.cand;
    if (!b || !c || b.pct == null || c.pct == null) return { word: 'UNEXAMINED', why: 'a fold gave no share', examined };
    if (!(b.durSec >= STILL_MIN_SEC) || !(b.pct <= STILL_MAX_PCT)) return { word: 'UNEXAMINED', why: 'a night is not a still night by the line', examined };
    examined++;
    if (Math.abs(c.pct - b.pct) > KEEP_MAX_POINTS) moved++;
  }
  return moved ? { word: 'REFUSED', why: 'a still night moved over the line', examined } : { word: 'KEEPS', why: 'each still night stayed inside the line', examined };
}

/* ── MADE-UP RECORDS ───────────────────────────────────────────────────────────────────────────── */
function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
function stamp(ms) {
  return new Date(Date.UTC(2026, 0, 1, 23, 0, 0) + ms).toISOString().replace('Z', '');
}
/** A pulse of 60 /min at 55 Hz on three LEDs. */
function madePpg(sec) {
  const fsHz = 55;
  const out = ['Phone timestamp;sensor timestamp [ns];channel 0;channel 1;channel 2;ambient'];
  for (let i = 0; i < sec * fsHz; i++) {
    const t = i / fsHz;
    const ph = t % 1;
    const pulse = Math.exp(-((ph - 0.25) ** 2) / 0.006) + 0.35 * Math.exp(-((ph - 0.55) ** 2) / 0.012);
    const v = Math.round(300000 - 6000 * pulse);
    out.push(stamp(t * 1000) + ';' + Math.round(t * 1e9) + ';' + v + ';' + (v + 500) + ';' + (v - 500) + ';1000');
  }
  return out.join('\n') + '\n';
}
/** ACC at 52 Hz in mg. `shake` = { axis, mg, hz } | null, `noiseMg` = uniform ± per axis. */
function madeAcc(sec, shake, noiseMg, seed) {
  const fsHz = 52;
  const rnd = lcg(seed);
  const out = ['Phone timestamp;sensor timestamp [ns];X [mg];Y [mg];Z [mg]'];
  for (let i = 0; i < sec * fsHz; i++) {
    const t = i / fsHz;
    const a = [0, 0, 1000];
    if (shake) a[shake.axis] += shake.mg * Math.sin(2 * Math.PI * shake.hz * t);
    for (let k = 0; k < 3; k++) a[k] += noiseMg ? (2 * rnd() - 1) * noiseMg : 0;
    out.push(stamp(t * 1000) + ';' + Math.round(t * 1e9) + ';' + a.map((v) => Math.round(v)).join(';'));
  }
  return out.join('\n') + '\n';
}

function selftest(dspText) {
  const legs = [];
  const ok = (name, cond, got) => legs.push({ name, pass: !!cond, got: got === undefined ? '' : String(got) });

  // the patch
  ok('the node source has the pinned hash', sha256(dspText) === DSP_SHA256, sha256(dspText).slice(0, 12));
  let cand = null;
  try {
    cand = dspSource(dspText, 'cand');
  } catch (e) {
    ok('each patch site matches one time', false, e.message);
  }
  if (cand != null) {
    ok('each patch site matches one time', cand !== dspText && cand.includes('Math.hypot(r.x - _l2bx[i]'));
    let threw = false;
    try {
      dspSource(cand + PATCH[0].find, 'cand');
    } catch {
      threw = true;
    }
    ok('a source with two sites refuses', threw);
    ok('the gate of main is the source unchanged', dspSource(dspText, 'main') === dspText);
  }

  // the selection rule
  const F = (name, dir, bytes, superseded) => ({ name, dir, bytes, superseded: !!superseded });
  const big = 300e6;
  const list = ['2026-06-10', '2026-06-11', '2026-06-12', '2026-06-14', '2026-06-15'];
  const files = [
    // 06-15: a PPG file with no ACC file → the night gives nothing
    F('Polar_Sense_AAAA0001_20260615_230000_PPG.txt', 'a', big),
    // 06-14: PSL names, ACC starts 2 s later, GYRO beside it
    F('Polar_Sense_AAAA0001_20260614_225958_PPG.txt', 'a', big),
    F('Polar_Sense_AAAA0001_20260614_230000_ACC.txt', 'a', 9e6),
    F('Polar_Sense_AAAA0001_20260614_230000_GYRO.txt', 'a', 9e6),
    // 06-12: a start after midnight belongs to the night before; box names; a fragment loses
    F('Polar_VeritySense_AAAA0001_20260613013000_PPG.txt', 'b', big),
    F('Polar_VeritySense_AAAA0001_20260613013001_ACC.txt', 'b', 9e6),
    F('Polar_VeritySense_AAAA0001_20260613013001_ACCRUNS.txt', 'b', 100),
    F('Polar_VeritySense_AAAA0001_20260612220000_PPG.txt', 'b', 20e6),
    F('Polar_VeritySense_AAAA0001_20260612220000_ACC.txt', 'b', 1e6),
    // 06-11: a superseded copy is out, the other copy stays; the ACC of another device does not pair
    F('Polar_Sense_AAAA0001_20260611_230000_PPG.txt', 'c', big + 5, true),
    F('Polar_Sense_AAAA0001_20260611_230000_PPG.txt', 'd', big),
    F('Polar_Sense_BBBB0002_20260611_230000_ACC.txt', 'd', 9e6),
    F('Polar_Sense_AAAA0001_20260611_230030_ACC.txt', 'd', 9e6),
    // 06-10: counts, but it is the fourth night
    F('Polar_Sense_AAAA0001_20260610_230000_PPG.txt', 'a', big),
    F('Polar_Sense_AAAA0001_20260610_230000_ACC.txt', 'a', 9e6),
    // a night outside the list, a file over the size cap, an ACC file in another directory, an H10 file
    F('Polar_Sense_AAAA0001_20260620_230000_PPG.txt', 'a', big),
    F('Polar_Sense_AAAA0001_20260620_230000_ACC.txt', 'a', 9e6),
    F('Polar_H10_CCCC0003_20260614_230000_ACC.txt', 'a', 9e6)
  ];
  const sel = selectNights(files, list);
  ok('the rule gives the three newest nights that count', sel.map((s) => s.night).join(',') === '2026-06-14,2026-06-12,2026-06-11', sel.map((s) => s.night).join(','));
  ok('a start after midnight joins the night before, and the fragment loses', sel[1] && sel[1].ppg.name === 'Polar_VeritySense_AAAA0001_20260613013000_PPG.txt');
  ok('the runs file of the ACC is found', sel[1] && sel[1].accRuns && sel[1].accRuns.name.endsWith('_ACCRUNS.txt'));
  ok('the gyroscope file is found', sel[0] && sel[0].gyro && !sel[0].magn);
  ok('a superseded copy is out and the device must match', sel[2] && sel[2].ppg.dir === 'd' && sel[2].acc.name === 'Polar_Sense_AAAA0001_20260611_230030_ACC.txt');
  ok(
    'a file over the size cap does not count',
    selectNights([F('Polar_Sense_AAAA0001_20260614_230000_PPG.txt', 'a', 600e6), F('Polar_Sense_AAAA0001_20260614_230000_ACC.txt', 'a', 9e6)], list).length === 0
  );
  ok(
    'an ACC file in another directory does not pair',
    selectNights([F('Polar_Sense_AAAA0001_20260614_230000_PPG.txt', 'a', big), F('Polar_Sense_AAAA0001_20260614_230000_ACC.txt', 'z', 9e6)], list).length === 0
  );
  ok(
    'an ACC file over 120 s away does not pair',
    selectNights([F('Polar_Sense_AAAA0001_20260614_230000_PPG.txt', 'a', big), F('Polar_Sense_AAAA0001_20260614_230201_ACC.txt', 'a', 9e6)], list).length === 0
  );
  ok('a bad stamp gives no file', parseName('Polar_Sense_AAAA0001_20260231_230000_PPG.txt') === null && parseName('Polar_Sense_AAAA0001_20260614_240000_PPG.txt') === null);
  ok('the order of the input does not move the picks', JSON.stringify(selectNights(files.slice().reverse(), list)) === JSON.stringify(sel));

  // the lines
  const still = { pct: 1.0, durSec: 6 * 3600 };
  const row = (b, c) => ({ main: b, cand: c });
  ok('three still nights inside the line: KEEPS', decide([row(still, { pct: 2.0 }), row(still, { pct: 0.0 }), row(still, { pct: 1.0 })]).word === 'KEEPS');
  ok('one night over the line: REFUSED', decide([row(still, { pct: 2.1 }), row(still, { pct: 1.0 }), row(still, { pct: 1.0 })]).word === 'REFUSED');
  ok('a fall over the line is also REFUSED', decide([row({ pct: 4.0, durSec: 5 * 3600 }, { pct: 2.9 }), row(still, still), row(still, still)]).word === 'REFUSED');
  ok('two nights: UNEXAMINED', decide([row(still, still), row(still, still)]).word === 'UNEXAMINED');
  ok('a night over the still line: UNEXAMINED', decide([row({ pct: 5.1, durSec: 6 * 3600 }, { pct: 5.1 }), row(still, still), row(still, still)]).word === 'UNEXAMINED');
  ok('a short night: UNEXAMINED', decide([row({ pct: 1.0, durSec: 3.9 * 3600 }, { pct: 1.0 }), row(still, still), row(still, still)]).word === 'UNEXAMINED');
  ok('an absent share is not a zero: UNEXAMINED', decide([row({ pct: null, durSec: 6 * 3600 }, { pct: 0 }), row(still, still), row(still, still)]).word === 'UNEXAMINED');
  ok('an absent fold: UNEXAMINED', decide([row(still, null), row(still, still), row(still, still)]).word === 'UNEXAMINED');

  // the plant and the made-up still record, through the node
  if (cand != null) {
    const ppg = madePpg(360);
    const run = (acc) => ({ main: fold(dspText, 'main', { ppg, acc }), cand: fold(dspText, 'cand', { ppg, acc }) });
    const across = run(madeAcc(360, { axis: 0, mg: 300, hz: 3 }, 0, 1));
    ok('the made-up record gives beats', across.main.nBeats > 300, across.main.nBeats);
    ok('main does not see the shake across gravity', across.main.pct != null && across.main.pct <= PLANT_BASE_MAX_PCT, across.main.pct);
    ok('the repair sees the shake across gravity', across.cand.pct != null && across.cand.pct >= PLANT_MIN_PCT, across.cand.pct);
    const along = run(madeAcc(360, { axis: 2, mg: 300, hz: 3 }, 0, 2));
    ok('both gates see the shake along gravity', along.main.pct >= PLANT_MIN_PCT && along.cand.pct >= PLANT_MIN_PCT, along.main.pct + ' / ' + along.cand.pct);
    const quiet = run(madeAcc(360, null, 15, 3));
    ok(
      'a made-up still record with noise of 15 mg stays inside the line',
      quiet.main.pct != null && quiet.cand.pct != null && Math.abs(quiet.cand.pct - quiet.main.pct) <= KEEP_MAX_POINTS,
      quiet.main.pct + ' / ' + quiet.cand.pct
    );
    const flat = run(madeAcc(360, null, 0, 4));
    ok('a made-up record with no motion gives the same share under both gates', flat.main.pct === flat.cand.pct && flat.main.pct != null, flat.main.pct + ' / ' + flat.cand.pct);
  }
  return legs;
}

/* ── THE READ ──────────────────────────────────────────────────────────────────────────────────── */
function walk(root, any) {
  const out = [];
  const seen = new Set();
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let real;
    let names;
    try {
      real = fs.realpathSync(dir);
      if (seen.has(real)) continue;
      seen.add(real);
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    const here = new Set(names);
    for (const name of names) {
      const full = path.join(dir, name);
      let st;
      try {
        st = fs.statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) stack.push(full);
      else if (st.isFile() && name.endsWith('.txt') && (any || /^Polar_(Sense|VeritySense)_/.test(name))) out.push({ name, dir, bytes: st.size, superseded: here.has(name + '.superseded') });
    }
  }
  return out;
}

function corpusDir() {
  if (process.env.DEX_UPLOADS) return path.resolve(process.env.DEX_UPLOADS);
  const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  return path.join(path.dirname(common), 'uploads');
}

function childFold(gate, pick) {
  const spec = { gate };
  for (const k of ['ppg', 'acc', 'gyro', 'magn', 'ppgRuns', 'accRuns']) spec[k] = pick[k] ? path.join(pick[k].dir, pick[k].name) : null;
  const res = spawnSync(process.execPath, ['--max-old-space-size=6144', fileURLToPath(import.meta.url), '--fold'], {
    input: JSON.stringify(spec),
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'ignore'],
    maxBuffer: 1 << 20
  });
  if (res.status !== 0) return null;
  try {
    return JSON.parse(res.stdout);
  } catch {
    return null;
  }
}

/**
 * `--count`: NAMES AND SIZES ONLY (board #20655 items 1 and 2). It opens no file. It prints the count
 * of files after each step of the rule, and no name of a file, a directory or a night.
 */
function countSteps(root, nights) {
  const lines = [];
  const say = (k, v) => lines.push(k + ': ' + v);
  let rootOk = false;
  try {
    rootOk = fs.statSync(root).isDirectory();
  } catch {
    rootOk = false;
  }
  say('the corpus root is a directory', rootOk ? 'yes' : 'no');
  const all = rootOk ? walk(root, true) : [];
  say('.txt files under the root', all.length);
  const ppgEnd = all.filter((f) => f.name.endsWith('_PPG.txt'));
  say('files that end with _PPG.txt', ppgEnd.length);
  say('…of those, the name starts with Polar_', ppgEnd.filter((f) => f.name.startsWith('Polar_')).length);
  say('…of those, the name holds Sense', ppgEnd.filter((f) => f.name.includes('Sense')).length);
  say('…of those, the first name pattern matches', ppgEnd.filter((f) => RE_PSL.test(f.name)).length);
  say('…of those, the second name pattern matches', ppgEnd.filter((f) => RE_BOX.test(f.name)).length);
  const parsed = all.filter((f) => parseName(f.name));
  /* The SHAPE of a name that no pattern reads: each digit as 9, each letter outside the fixed words as
     X. A shape holds no stamp and no device, so it is not a name. */
  const shapeOf = (n) => n.replace(/Polar|VeritySense|Sense|H10|PPG|ACC|GYRO|MAGN|txt/g, (w) => '<' + w + '>').replace(/<(\w+)>|[A-Za-z]|\d/g, (c, w) => (w ? w : /\d/.test(c) ? '9' : 'X'));
  const shapes = new Map();
  for (const f of ppgEnd) {
    if (parseName(f.name)) continue;
    const k = shapeOf(f.name) + ' · ' + (f.bytes < PPG_MIN_BYTES ? 'under' : f.bytes > PPG_MAX_BYTES ? 'over' : 'inside') + ' the size limits';
    shapes.set(k, (shapes.get(k) || 0) + 1);
  }
  for (const [k, v] of [...shapes].sort((x, y) => y[1] - x[1]).slice(0, 12)) say('a _PPG.txt shape that no pattern reads · ' + k, v);
  say('step 2 · Verity files with a stamp that parses', parsed.length);
  const live = parsed.filter((f) => !f.superseded);
  say('step 2 · less the superseded files', live.length);
  const names = new Set(live.map((f) => f.name));
  say('step 2 · distinct names', names.size);
  const allowed = new Set(nights);
  const ppg = live.filter((f) => parseName(f.name).stream === 'PPG');
  const ppgIn = ppg.filter((f) => allowed.has(nightKeyOf(parseName(f.name).t0)));
  say('PPG files, all nights', ppg.length);
  say('step 1 · PPG files of a night in the list', ppgIn.length);
  say('…nights of the list with one or more PPG files', new Set(ppgIn.map((f) => nightKeyOf(parseName(f.name).t0))).size);
  say('step 3 · …size under the lower limit', ppgIn.filter((f) => f.bytes < PPG_MIN_BYTES).length);
  say('step 3 · …size inside the limits', ppgIn.filter((f) => f.bytes >= PPG_MIN_BYTES && f.bytes <= PPG_MAX_BYTES).length);
  say('step 3 · …size over the upper limit', ppgIn.filter((f) => f.bytes > PPG_MAX_BYTES).length);
  const inSize = ppgIn.filter((f) => f.bytes >= PPG_MIN_BYTES && f.bytes <= PPG_MAX_BYTES);
  const accs = live.filter((f) => parseName(f.name).stream === 'ACC').map((f) => ({ ...f, ...parseName(f.name) }));
  const near = (f, sameDir, sec) => {
    const p = parseName(f.name);
    return accs.some((a) => a.dev === p.dev && (!sameDir || a.dir === f.dir) && Math.abs(a.t0 - p.t0) <= sec * 1000);
  };
  for (const [label, set] of [
    ['PPG files of a listed night', ppgIn],
    ['…and inside the size limits', inSize]
  ]) {
    say('step 3 · ' + label + ' · ACC file, same directory, inside 120 s', set.filter((f) => near(f, true, COMPANION_MAX_SEC)).length);
    say('step 3 · ' + label + ' · ACC file, any directory, inside 120 s', set.filter((f) => near(f, false, COMPANION_MAX_SEC)).length);
    say('step 3 · ' + label + ' · ACC file, same directory, inside 1 h', set.filter((f) => near(f, true, 3600)).length);
    say('step 3 · ' + label + ' · ACC file, any directory, same night', set.filter((f) => near(f, false, 12 * 3600)).length);
  }
  say('steps 4 and 5 · nights that the rule selects', selectNights(all, nights).length + ' of ' + NIGHT_COUNT);
  return lines;
}

function main() {
  const args = process.argv.slice(2);
  const known = ['--selftest', '--run', '--fold', '--count'];
  if (args.length !== 1 || !known.includes(args[0])) {
    console.error('usage: node tools/ppg-motion-gate-still-nights.mjs --selftest | --count | --run');
    process.exit(2);
  }
  const dspText = fs.readFileSync(path.join(REPO, DSP_FILE), 'utf8');

  if (args[0] === '--fold') {
    const spec = JSON.parse(fs.readFileSync(0, 'utf8'));
    const rd = (p) => (p ? fs.readFileSync(p, 'utf8') : null);
    const out = fold(dspText, spec.gate, { ppg: rd(spec.ppg), acc: rd(spec.acc), gyro: rd(spec.gyro), magn: rd(spec.magn), ppgRuns: rd(spec.ppgRuns), accRuns: rd(spec.accRuns) });
    process.stdout.write(JSON.stringify(out));
    return;
  }

  if (args[0] === '--count') {
    const nights = nightList();
    for (const l of countSteps(corpusDir(), nights)) console.log(l);
    return;
  }

  const legs = selftest(dspText);
  const bad = legs.filter((l) => !l.pass);
  if (args[0] === '--selftest') {
    for (const l of legs) console.log((l.pass ? '  ok   ' : '  FAIL ') + l.name + (l.got ? '  [' + l.got + ']' : ''));
    console.log('selftest: ' + (legs.length - bad.length) + ' of ' + legs.length + ' legs pass');
    process.exit(bad.length ? 1 : 0);
  }

  // --run
  if (bad.length) {
    console.log('WORD: UNEXAMINED — the self-test has ' + bad.length + ' failed leg(s); no night was opened');
    process.exit(2);
  }
  const nights = nightList();
  const picks = selectNights(walk(corpusDir()), nights);
  console.log('nights in the list: ' + nights.length + ' · nights selected: ' + picks.length + ' of ' + NIGHT_COUNT);
  const rows = [];
  if (picks.length === NIGHT_COUNT) {
    for (const p of picks) {
      const mainFold = childFold('main', p);
      const candFold = mainFold ? childFold('cand', p) : null;
      rows.push({ main: mainFold, cand: candFold });
      if (!mainFold || !candFold) break;
    }
  }
  const d = decide(rows.length === NIGHT_COUNT || !picks.length ? rows : rows.concat(new Array(NIGHT_COUNT - rows.length).fill({ main: null, cand: null })));
  console.log('WORD: ' + d.word + ' — ' + d.why + ' · still nights examined: ' + d.examined + ' of ' + NIGHT_COUNT);
  process.exit(d.word === 'KEEPS' ? 0 : d.word === 'REFUSED' ? 1 : 2);
}

main();
