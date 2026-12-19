#!/usr/bin/env node
/*
 * tools/ring-flat-optics.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════════
 * THE WORN RING EMITS A FLAT 100. DOES THE LIGHT SENSOR LOSE THE PULSE, OR DOES THE SOFTWARE?
 *
 * `briefs/O2RING-RAW-DUAL-WAVELENGTH-FOLLOWUPS-2026-08-05-BRIEF.md` §8 asks it. The pleth stream
 * cannot answer, because its 100 means "no pulse" for both causes. The raw two-channel stream can.
 *
 *   PINNED    a raw channel holds one value for 5 samples or more inside the flat run. The front end
 *             gave no signal, so the flat run is a true loss.
 *   PULSE     no channel holds a value, and a raw channel repeats at the beat period from before the
 *             run. The sensor still saw the pulse, and the ring software dropped it.
 *   NEITHER   the third outcome. The brief attaches no mechanism to it.
 *   SHORT     no channel holds a value, and the run is under 3 s, so a beat period cannot repeat.
 *   NO_BEAT   no channel holds a value, and the 10 s before the run give no beat period to look for.
 *
 * A FLAT RUN is 200 pleth samples or more at 100, with the beat marker 156 left out and a signal that
 * varies on both sides. `varied` is the rule of the sidecar (`bracket_side` in `writers.py`): 20 values
 * or more in 375 rows. §D of `docs/O2RING-FINGER-OFF-2026-09-19.md` asks for two beat markers as well.
 * That stricter count stands beside the result.
 *
 * THE CONTROLS. A pulse test that never fires would call each run NEITHER. So the same test reads
 * ordinary worn windows, and it reads the flat stream of a ring with no finger in it. The rate of
 * PINNED in ordinary worn windows stands beside the result, because a channel that holds a value all
 * night would explain nothing.
 *
 * THE RING'S OWN WORD. Each one-second reply in `*_OXYFRAME.txt` states whether the ring senses a
 * finger. A flat run that lies between two varied stretches was called worn until 2026-12-19. The
 * ring reports no finger in most of those runs, so each run states that answer too. The report also
 * counts the runs whose second raw channel sits near zero, the level of a ring with no finger in it.
 * Both counts came after the rule above, and neither one moves the verdict.
 *
 * Usage:
 *   node tools/ring-flat-optics.mjs --dir <captures> [--json]
 *   node tools/ring-flat-optics.mjs --selftest
 *   node tools/ring-flat-optics.mjs --verdict-sample
 *
 * The output carries pooled figures and no night name.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { populationVerdict, ruleLine, snapshotNights } from './corpus-scope-core.mjs';
import { makeVerdict, printVerdict } from './verdict-emit.mjs';

const TOOL = 'tools/ring-flat-optics.mjs';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const FLAT = 100;
const MARKER = 156;
/** `T_STUCK` of `capture-host/writers.py`. */
const MIN_FLAT = 200;
/** A flat run ends where the rows stop for this long. */
const GAP_MS = 1000;
/** `BRACKET_WINDOW` and `BRACKET_VARIED_MIN` of `writers.py`; the markers are the bar of §D. */
const SIDE_ROWS = 375;
const SIDE_MARKERS = 2;
const SIDE_VALUES = 20;
/** §8.4: a channel is pinned at this many equal samples. */
const PIN_ROWS = 5;
const MIN_COVER = 0.8;
const COVER_GAP_MS = 500;
/** The pulse test: 3 s or more, and this autocorrelation at the beat period. */
const PULSE_MIN_MS = 3000;
const PULSE_R = 0.5;
const GRID_MS = 20;
/** The controls: window lengths, and one worn window of each length per half hour. */
const CONTROL_MS = [3000, 5000, 10000];
const CONTROL_STEP_MS = 1800e3;
const WORN_BAR = 0.8;
const OFF_BAR = 0.05;
/** The second raw channel stayed within 410 of zero in each finger-off segment of 2026-09-19. */
const DARK = 1000;

/* ── ONE PARSER: `DexClock.parseTimestamp` of `clock.js`, in its own realm. Each minute goes through
   it once, and the seconds of a row come from its digits. ── */
const parseStamp = (() => {
  const ctx = vm.createContext({});
  ctx.window = ctx;
  vm.runInContext(readFileSync(join(ROOT, 'clock.js'), 'utf8'), ctx);
  const parse = vm.runInContext('DexClock.parseTimestamp', ctx);
  return (raw) => {
    const r = parse(raw, {});
    return r ? r.tMs : null;
  };
})();

/** The rows of one stream file: `{ n, t, cols }`, with one typed array per channel. Null when the
 *  file names no such channel. A row with a blank value or a stamp nobody can read is dropped. */
export function readStream(buf, channels) {
  const SEMI = 59,
    NL = 10;
  let at = 0,
    pick = null,
    minute = '',
    minuteMs = null,
    n = 0;
  const cap = Math.ceil(buf.length / 24) + 1,
    t = new Float64Array(cap),
    cols = channels.map(() => new Int32Array(cap));
  while (at < buf.length) {
    let end = buf.indexOf(NL, at);
    if (end < 0) end = buf.length;
    const from = at;
    at = end + 1;
    if (end - from < 8 || buf[from] === 35) continue; // a comment line
    if (buf[from] === 80) {
      const names = buf.toString('latin1', from, end).trim().split(';');
      pick = channels.map((c) => names.indexOf(c));
      if (pick.some((i) => i < 0)) return null;
      continue;
    }
    if (pick === null) return null;
    const head = buf.toString('latin1', from, from + 16);
    if (head !== minute) {
      minute = head;
      minuteMs = parseStamp(head);
    }
    const sec = digits(buf, from + 17, 2),
      ms = digits(buf, from + 20, 3);
    if (minuteMs === null || sec === null || ms === null) continue;
    let col = 0,
      start = from,
      good = 0;
    for (let i = from; i <= end; i++) {
      if (i !== end && buf[i] !== SEMI) continue;
      const k = pick.indexOf(col);
      if (k >= 0) {
        const v = integer(buf, start, i);
        if (v !== null) {
          cols[k][n] = v; // an Int32Array wraps the old unsigned read back to its sign
          good++;
        }
      }
      col++;
      start = i + 1;
    }
    if (good !== channels.length) continue;
    t[n] = minuteMs + sec * 1000 + ms;
    n++;
  }
  return { n, t: t.subarray(0, n), cols: cols.map((c) => c.subarray(0, n)) };
}

/** The finger state of each ring reply: `{ t, worn }`. Null when the file has no such column. */
export function readContacts(text) {
  const lines = String(text).split('\n'),
    head = lines.find((l) => l.startsWith('Phone')),
    k = head ? head.trim().split(';').indexOf('contact') : -1;
  if (k < 0) return null;
  const out = [];
  for (const l of lines) {
    const f = l.trim().split(';');
    if (f[k] === undefined || !/^\d+$/.test(f[k])) continue;
    const t = parseStamp(f[0]);
    if (t !== null) out.push({ t, worn: f[k] === '1' });
  }
  return out;
}

/** What the ring said in `[t0, t1]`: `finger`, `no finger` (half the replies or more), or null when
 *  no reply falls inside. A reply describes the second before it, so the window moves half a second. */
export function fingerIn(contacts, t0, t1) {
  const inside = (contacts ?? []).filter((c) => c.t >= t0 + 500 && c.t <= t1 + 500);
  if (!inside.length) return null;
  return 2 * inside.filter((c) => !c.worn).length >= inside.length ? 'no finger' : 'finger';
}

function digits(buf, from, len) {
  let v = 0;
  for (let i = from; i < from + len; i++) {
    const d = buf[i] - 48;
    if (!(d >= 0 && d <= 9)) return null;
    v = v * 10 + d;
  }
  return v;
}

function integer(buf, from, to) {
  const neg = buf[from] === 45,
    first = neg ? from + 1 : from,
    last = buf[to - 1] === 13 ? to - 1 : to;
  if (last <= first) return null;
  const v = digits(buf, first, last - first);
  return v === null ? null : neg ? -v : v;
}

/** Each run of MIN_FLAT samples or more at 100: first and last row, and the count without markers. */
export function flatRuns(pleth) {
  const { n, t } = pleth,
    v = pleth.cols[0],
    out = [];
  let a = -1,
    b = -1,
    count = 0;
  const close = () => {
    if (count >= MIN_FLAT) out.push({ a, b, n: count, t0: t[a], t1: t[b] });
    a = -1;
    count = 0;
  };
  for (let i = 0; i < n; i++) {
    if (a >= 0 && t[i] - t[i - 1] > GAP_MS) close();
    if (v[i] === MARKER) continue;
    if (v[i] !== FLAT) {
      close();
      continue;
    }
    if (a < 0) a = i;
    b = i;
    count++;
  }
  close();
  return out;
}

/** True when the rows `[from, to)` vary, with `minMarkers` beat markers or more. */
export function varied(pleth, from, to, minMarkers = 0) {
  if (from < 0 || to > pleth.n || pleth.t[to - 1] - pleth.t[from] > 2 * (SIDE_ROWS * 8)) return false;
  const seen = new Set();
  let markers = 0;
  for (let i = from; i < to; i++) {
    if (pleth.cols[0][i] === MARKER) markers++;
    else seen.add(pleth.cols[0][i]);
  }
  return markers >= minMarkers && seen.size >= SIDE_VALUES;
}

/** The median beat period of the 10 s before row `at`, or null under four intervals. */
export function beatBefore(pleth, at) {
  const marks = [];
  for (let i = at - 1; i >= 0 && pleth.t[at] - pleth.t[i] <= 10000; i--) if (pleth.cols[0][i] === MARKER) marks.push(pleth.t[i]);
  const gaps = [];
  for (let i = 1; i < marks.length; i++) gaps.push(marks[i - 1] - marks[i]);
  const ok = gaps.filter((g) => g >= 330 && g <= 2000).sort((x, y) => x - y);
  return ok.length >= 4 ? ok[ok.length >> 1] : null;
}

const firstAt = (t, ms) => {
  let lo = 0,
    hi = t.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (t[mid] < ms) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

/** The autocorrelation of one channel at the beat period. Null when the window is flat. */
export function pulseR(t, v, a, b, t0, t1, beatMs) {
  const m = Math.floor((t1 - t0) / GRID_MS),
    sum = new Float64Array(m),
    cnt = new Float64Array(m);
  for (let i = a; i < b; i++) {
    const k = Math.floor((t[i] - t0) / GRID_MS);
    if (k >= 0 && k < m) {
      sum[k] += v[i];
      cnt[k]++;
    }
  }
  let last = null;
  const x = new Float64Array(m);
  for (let k = 0; k < m; k++) if (cnt[k]) last = last === null ? sum[k] / cnt[k] : last;
  if (last === null) return null;
  for (let k = 0; k < m; k++) {
    if (cnt[k]) last = sum[k] / cnt[k];
    x[k] = last;
  }
  // Take the mean of one beat out of each point, so a slow drift does not read as a repeat.
  const half = Math.max(1, Math.round(beatMs / GRID_MS / 2)),
    y = new Float64Array(m);
  for (let k = 0; k < m; k++) {
    let s = 0,
      c = 0;
    for (let j = Math.max(0, k - half); j <= Math.min(m - 1, k + half); j++) {
      s += x[j];
      c++;
    }
    y[k] = x[k] - s / c;
  }
  let best = null;
  for (let lag = Math.round((0.85 * beatMs) / GRID_MS); lag <= Math.round((1.15 * beatMs) / GRID_MS) && lag < m; lag++) {
    let xy = 0,
      xx = 0,
      yy = 0;
    for (let k = lag; k < m; k++) {
      xy += y[k] * y[k - lag];
      xx += y[k] * y[k];
      yy += y[k - lag] * y[k - lag];
    }
    if (xx > 0 && yy > 0) {
      const r = xy / Math.sqrt(xx * yy);
      best = best === null ? r : Math.max(best, r);
    }
  }
  return best;
}

/** What the raw channels did in `[t0, t1]`. `outcome` is null when they cover too little of it. */
export function readWindow(raw, t0, t1, beatMs) {
  const a = firstAt(raw.t, t0),
    b = firstAt(raw.t, t1 + 1);
  let dark = 0,
    before = t0;
  for (let i = a; i <= b; i++) {
    const now = i < b ? raw.t[i] : t1;
    if (now - before > COVER_GAP_MS) dark += now - before;
    before = now;
  }
  if (b - a < PIN_ROWS || 1 - dark / (t1 - t0) < MIN_COVER) return { outcome: null };
  const held = raw.cols.map((v) => {
    let rows = 0,
      zero = 0,
      run = 1;
    for (let i = a + 1; i <= b; i++) {
      if (i < b && v[i] === v[i - 1]) {
        run++;
        continue;
      }
      if (run >= PIN_ROWS) {
        rows += run;
        if (v[i - 1] === 0) zero += run;
      }
      run = 1;
    }
    return { share: rows / (b - a), zeroShare: rows ? zero / rows : null };
  });
  const top = held[0].share >= held[1].share ? held[0] : held[1];
  if (top.share > 0) return { outcome: 'PINNED', share: top.share, zeroShare: top.zeroShare };
  if (t1 - t0 < PULSE_MIN_MS) return { outcome: 'SHORT' };
  if (beatMs === null) return { outcome: 'NO_BEAT' };
  const rs = raw.cols.map((v) => pulseR(raw.t, v, a, b, t0, t1, beatMs)).filter((r) => r !== null),
    r = rs.length ? Math.max(...rs) : null;
  return { outcome: r !== null && r >= PULSE_R ? 'PULSE' : 'NEITHER', r };
}

/** True when the median of the second raw channel in the window is near zero but not held there. */
function isDark(raw, t0, t1) {
  const part = raw.cols[1].slice(firstAt(raw.t, t0), firstAt(raw.t, t1 + 1)).sort();
  if (!part.length) return null;
  const mid = part[part.length >> 1];
  return mid !== 0 && Math.abs(mid) <= DARK;
}

/** One session: the worn flat runs with their outcomes, and the two sets of control windows. */
export function readSession(pleth, raw, contacts = null) {
  const runs = [],
    wornControl = [],
    offControl = [],
    flats = flatRuns(pleth);
  for (const f of flats) {
    const both = (markers) => varied(pleth, f.a - SIDE_ROWS, f.a, markers) && varied(pleth, f.b + 1, f.b + 1 + SIDE_ROWS, markers);
    if (both(0))
      runs.push({ ms: f.t1 - f.t0, n: f.n, beats: both(SIDE_MARKERS), finger: fingerIn(contacts, f.t0, f.t1), dark: isDark(raw, f.t0, f.t1), ...readWindow(raw, f.t0, f.t1, beatBefore(pleth, f.a)) });
    else if (f.b >= pleth.n - 2 && f.n >= 2000) {
      for (const ms of CONTROL_MS) offControl.push({ ms, ...readWindow(raw, f.t0 + 5000, f.t0 + 5000 + ms, beatBefore(pleth, f.a) ?? 1000) });
    }
  }
  let next = pleth.n ? pleth.t[0] + 60000 : Infinity;
  for (let i = SIDE_ROWS; i < pleth.n - SIDE_ROWS * 4; i++) {
    if (pleth.t[i] < next) continue;
    const beat = varied(pleth, i, i + SIDE_ROWS, SIDE_MARKERS) ? beatBefore(pleth, i) : null;
    if (beat === null) {
      next = pleth.t[i] + 10000;
      continue;
    }
    for (const ms of CONTROL_MS) wornControl.push({ ms, ...readWindow(raw, pleth.t[i], pleth.t[i] + ms, beat) });
    next = pleth.t[i] + CONTROL_STEP_MS;
  }
  return { runs, wornControl, offControl };
}

const tally = (list) => {
  const c = { PINNED: 0, PULSE: 0, NEITHER: 0, SHORT: 0, NO_BEAT: 0, uncovered: 0 };
  for (const w of list) c[w.outcome ?? 'uncovered']++;
  return c;
};
/** The share of windows that the pulse test read as a pulse, out of the windows it could read. */
const pulseShare = (c) => {
  const n = c.PULSE + c.NEITHER;
  return n ? c.PULSE / n : null;
};

/**
 * The verdict over the sessions. PASS says that no worn flat run hides a pulse which the raw channels
 * still saw. A run that nobody could read is excluded and counted.
 */
export function judge(sessions, { evidence = [TOOL], at = undefined } = {}) {
  const runs = sessions.flatMap((s) => s.runs),
    c = tally(runs),
    worn = tally(sessions.flatMap((s) => s.wornControl)),
    off = tally(sessions.flatMap((s) => s.offControl)),
    wornShare = pulseShare(worn),
    offShare = pulseShare(off),
    read = runs.filter((r) => r.outcome === 'PINNED' || r.outcome === 'PULSE' || r.outcome === 'NEITHER'),
    pinned = runs.filter((r) => r.outcome === 'PINNED'),
    wornWindows = worn.PINNED + worn.PULSE + worn.NEITHER;
  const status = !read.length
    ? 'NOT_RUN'
    : wornShare === null || offShare === null || wornShare < WORN_BAR || offShare > OFF_BAR
      ? 'UNKNOWN'
      : c.PULSE
        ? 'FAIL'
        : read.length < 3
          ? 'UNDERPOWERED'
          : 'PASS';
  const pct = (x) => (x === null ? 'no window' : `${(100 * x).toFixed(1)} %`);
  const reason = {
    NOT_RUN: 'no worn flat run of 3 s or more, or with a held value, has raw samples beside it',
    UNKNOWN: `a control failed: the test reads a pulse in ${pct(wornShare)} of worn windows and ${pct(offShare)} of finger-off windows`,
    FAIL: `${c.PULSE} of ${read.length} worn flat run(s) still carry the pulse in a raw channel`,
    UNDERPOWERED: `${read.length} readable run(s), and three are the least this tool judges`,
    PASS: null
  }[status];
  return makeVerdict({
    gate: 'ring-flat-optics',
    status,
    population: { checked: read.length, eligible: runs.length, excluded: runs.length - read.length },
    criterion: { name: 'worn_flat_runs_with_a_pulse_in_a_raw_channel', threshold: 0, unit: 'runs', direction: 'lte' },
    result:
      status === 'NOT_RUN'
        ? null
        : {
            sessions: sessions.length,
            runs: c,
            runsWithBeatsOnBothSides: tally(runs.filter((r) => r.beats)),
            runsWithNoFinger: tally(runs.filter((r) => r.finger === 'no finger')),
            runsWithAFinger: tally(runs.filter((r) => r.finger === 'finger')),
            runsWithNoFingerWord: runs.filter((r) => r.finger === null).length,
            longestRunWithAFingerMs: runs.filter((r) => r.finger === 'finger').reduce((m, r) => (m === null ? r.ms : Math.max(m, r.ms)), null),
            runsAtTheDarkLevel: runs.filter((r) => r.dark).length,
            darkRunsWithNoFinger: runs.filter((r) => r.dark && r.finger === 'no finger').length,
            pinnedAtZero: pinned.filter((r) => r.zeroShare === 1).length,
            pinnedOverHalf: pinned.filter((r) => r.share >= 0.5).length,
            wornControl: worn,
            wornControlPulseShare: wornShare,
            wornControlPinnedShare: wornWindows ? worn.PINNED / wornWindows : null,
            fingerOffControl: off,
            fingerOffPulseShare: offShare
          },
    evidence,
    reason,
    tool: TOOL,
    at
  });
}

/** The sessions of one night folder. A session needs both stream files under one name. */
export function readNight(dir) {
  const names = new Set(readdirSync(dir)),
    sessions = [],
    seen = new Set();
  let alone = 0,
    copies = 0;
  for (const f of names) {
    if (!/O2Ring.*_PPG\.txt$/.test(f)) continue;
    const g = f.replace('_PPG.txt', '_PPG2W.txt');
    const pleth = names.has(g) ? readStream(readFileSync(join(dir, f)), ['channel 0']) : null,
      raw = pleth ? readStream(readFileSync(join(dir, g)), ['channel 0', 'channel 1']) : null;
    if (!raw) {
      alone++;
      continue;
    }
    // The archive can hold one session under two names. Count it once.
    const key = [pleth.n, pleth.t[0], raw.n, raw.t[0]].join();
    if (seen.has(key)) {
      copies++;
      continue;
    }
    seen.add(key);
    const o = f.replace('_PPG.txt', '_OXYFRAME.txt');
    sessions.push(readSession(pleth, raw, names.has(o) ? readContacts(readFileSync(join(dir, o), 'utf8')) : null));
  }
  return { sessions, alone, copies };
}

/* ── A PLANTED SESSION. The pleth runs at 125 Hz with a beat each second. The raw channels run at
   200 Hz. `flats` states each flat stretch and what the raw channels do inside it. ── */
const T0 = Date.UTC(2026, 0, 1, 23, 0, 0);
function plant({ seconds = 300, flats = [], offFrom = null } = {}) {
  const wave = (s) => Math.exp(-(((s % 1) - 0.3) ** 2) / 0.01) + 0.4 * Math.exp(-(((s % 1) - 0.6) ** 2) / 0.02),
    inFlat = (s) => flats.find((f) => s >= f.s && s < f.s + f.len),
    off = (s) => offFrom !== null && s >= offFrom,
    pn = seconds * 125,
    rn = seconds * 200,
    pleth = { n: pn, t: new Float64Array(pn), cols: [new Int32Array(pn)] },
    raw = { n: rn, t: new Float64Array(rn), cols: [new Int32Array(rn), new Int32Array(rn)] };
  for (let i = 0; i < pn; i++) {
    const s = i / 125;
    pleth.t[i] = T0 + i * 8;
    pleth.cols[0][i] = off(s) || inFlat(s) ? FLAT : i % 125 === 40 ? MARKER : Math.round(60 + 80 * wave(s));
  }
  for (let i = 0; i < rn; i++) {
    const s = i / 200,
      f = inFlat(s),
      jitter = ((i * 7919) % 101) - 50; // a fixed pattern with no repeat at a beat period
    raw.t[i] = T0 + i * 5;
    for (const [k, level] of [2000000, 1500000].entries()) {
      let v = level + 40000 * wave(s) + jitter;
      if (off(s) || f?.raw === 'noise') v = level + jitter;
      if (f?.raw === 'zero') v = 0;
      raw.cols[k][i] = v;
    }
  }
  return { pleth, raw };
}
const planted = (o) => {
  const p = plant(o);
  return readSession(p.pleth, p.raw);
};
const text = (s, names) =>
  Buffer.from(
    [
      '# timebase=host-disciplined',
      ['Phone timestamp', 'sensor timestamp [ns]', ...names].join(';'),
      ...Array.from(s.t, (t, i) => [new Date(t).toISOString().slice(0, 23), '', ...s.cols.map((c) => c[i])].join(';'))
    ].join('\n')
  );

function selftest() {
  let passed = 0;
  const bad = [];
  const ok = (c, name) => {
    if (c) passed++;
    else bad.push(name);
  };
  const run = (raw, len = 6) => planted({ flats: [{ s: 100, len, raw }], offFrom: 250 });
  const zero = run('zero'),
    pulse = run('pulse'),
    noise = run('noise'),
    brief = run('pulse', 2);

  ok(zero.runs.length === 1 && zero.runs[0].n === 750, 'one flat run of 6 s reads as 750 samples');
  ok(zero.runs[0].outcome === 'PINNED' && zero.runs[0].zeroShare === 1, 'raw channels at zero read PINNED');
  ok(pulse.runs[0].outcome === 'PULSE', 'raw channels that still pulse read PULSE');
  ok(noise.runs[0].outcome === 'NEITHER', 'raw channels with no pulse and no held value read NEITHER');
  ok(brief.runs[0].outcome === 'SHORT', 'a run under 3 s makes no pulse claim');
  ok(zero.offControl.length === 3 && zero.offControl.every((w) => w.outcome === 'NEITHER'), 'a finger-off tail is a control, not a worn run');
  ok(zero.wornControl.length === 3 && zero.wornControl.every((w) => w.outcome === 'PULSE'), 'the pulse test fires on an ordinary worn window');
  ok(run('zero', 1.5).runs.length === 0, 'a flat stretch under 200 samples is not a run');

  const p = plant({ flats: [{ s: 100, len: 6, raw: 'pulse' }] });
  const cut = (from, to) => {
    const keep = [...p.raw.t.keys()].filter((i) => p.raw.t[i] < T0 + from * 1000 || p.raw.t[i] > T0 + to * 1000);
    return { n: keep.length, t: Float64Array.from(keep, (i) => p.raw.t[i]), cols: p.raw.cols.map((c) => Int32Array.from(keep, (i) => c[i])) };
  };
  ok(readSession(p.pleth, cut(101, 105)).runs[0].outcome === null, 'a run that the raw stream misses has no outcome');
  ok(readSession(p.pleth, cut(101, 101.4)).runs[0].outcome === 'PULSE', 'a gap under half a second leaves the run readable');

  const bare = plant({ flats: [{ s: 3, len: 6, raw: 'pulse' }] });
  ok(readSession(bare.pleth, bare.raw).runs[0].outcome === 'NO_BEAT', 'a run with no beat period before it makes no pulse claim');

  const said = (s) => [101, 102, 103, 104, 105].map((x) => ({ t: T0 + x * 1000, worn: s }));
  ok(readSession(p.pleth, p.raw, said(false)).runs[0].finger === 'no finger', 'a run states that the ring senses no finger');
  ok(readSession(p.pleth, p.raw, said(true)).runs[0].finger === 'finger', 'a run states that the ring senses a finger');
  ok(pulse.runs[0].finger === null && fingerIn([], 0, 1000) === null, 'a run with no reply inside states nothing');
  const words = readContacts('Phone timestamp;spo2;contact\n2026-01-01T23:00:01.000;97;1\n2026-01-01T23:00:02.000;;0\n2026-01-01T23:00:03.000;97;\n');
  ok(words.length === 2 && words[0].worn && !words[1].worn, 'a reply without a finger state is dropped');
  ok(readContacts('a;b\n1;2') === null, 'a reply file without the column is refused');
  const empty = plant({ flats: [{ s: 100, len: 6, raw: 'noise' }] });
  empty.raw.cols[1].fill(140, 100 * 200, 106 * 200);
  ok(
    readSession(empty.pleth, empty.raw).runs[0].dark === true && noise.runs[0].dark === false && zero.runs[0].dark === false,
    'the level of an empty ring is told from a lit one and from a held zero'
  );

  const marked = plant({ flats: [{ s: 100, len: 6, raw: 'zero' }] });
  marked.pleth.cols[0][100 * 125 + 300] = MARKER;
  ok(flatRuns(marked.pleth)[0].n === 749, 'a beat marker does not break a flat run, and it is not counted');
  marked.pleth.t.fill(T0 + 900000, 100 * 125 + 100, marked.pleth.n);
  ok(flatRuns(marked.pleth).length === 1 && flatRuns(marked.pleth)[0].n === 649, 'a gap in the rows ends a flat run');

  const short = plant({ seconds: 2 }),
    back = readStream(text(short.raw, ['channel 0', 'channel 1', 'motion']), ['channel 0', 'channel 1']);
  ok(back.n === 400 && back.t[7] === short.raw.t[7] && back.cols[1][399] === short.raw.cols[1][399], 'a stream file reads back to its own samples');
  const head = 'Phone timestamp;channel 0';
  const odd = readStream(Buffer.from([head, '2026-01-01T23:00:00.000;4294966954', '2026-01-01T23:00:00.008;', '2026-01-01T23:00:00.016;-7\r', '2026-01-01T2'].join('\n')), ['channel 0']);
  ok(odd.n === 2 && odd.cols[0][0] === -342 && odd.cols[0][1] === -7, 'an unsigned row returns to its sign, and a blank or torn row is dropped');
  ok(readStream(Buffer.from(head), ['channel 1']) === null, 'a file without the channel is refused');

  ok(judge([zero, zero, zero]).status === 'PASS', 'three held runs give PASS');
  ok(judge([zero, zero]).status === 'UNDERPOWERED', 'two runs are too few');
  ok(judge([zero, zero, pulse]).status === 'FAIL', 'one run with a live pulse gives FAIL');
  ok(judge([{ ...zero, offControl: [] }, zero, zero].map((s) => ({ ...s, offControl: [] }))).status === 'UNKNOWN', 'no finger-off window leaves the result UNKNOWN');
  ok(judge([zero, zero, zero].map((s) => ({ ...s, wornControl: noise.runs }))).status === 'UNKNOWN', 'a pulse test that does not fire leaves the result UNKNOWN');
  ok(judge([]).status === 'NOT_RUN' && judge([brief]).status === 'NOT_RUN', 'no readable run gives NOT_RUN');

  if (bad.length) {
    for (const b of bad) console.error(`✗ ${b}`);
    console.error(`${bad.length} selftest(s) failed, ${passed} passed`);
    process.exit(1);
  }
  console.log(`all ${passed} selftests passed`);
}

if (isCliEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, { valued: ['--dir'], boolean: ['--json', '--selftest', '--verdict-sample'] }, { tool: 'ring-flat-optics' });
  if (argv.includes('--selftest')) selftest();
  else if (argv.includes('--verdict-sample')) {
    const s = planted({ flats: [{ s: 100, len: 6, raw: 'pulse' }], offFrom: 250 });
    console.log(JSON.stringify(judge([s, s, s], { at: '2026-01-01T00:00:00Z' })));
  } else {
    const k = argv.indexOf('--dir'),
      base = k >= 0 ? argv[k + 1] : null;
    if (!base || !existsSync(base)) {
      console.error('ring-flat-optics: --dir <captures> names the folder of night folders');
      process.exit(2);
    }
    const before = snapshotNights(base),
      sessions = [];
    let alone = 0,
      copies = 0;
    for (const night of before.nights) {
      const r = readNight(join(base, night));
      sessions.push(...r.sessions);
      alone += r.alone;
      copies += r.copies;
    }
    const population = populationVerdict(before, snapshotNights(base), { tool: TOOL, evidence: [TOOL] }),
      verdict = judge(sessions, { evidence: [TOOL, 'the PPG.txt and PPG2W.txt of each ring session'] });
    if (argv.includes('--json')) console.log(JSON.stringify({ population, verdict, sessionsWithoutRaw: alone, secondCopies: copies }));
    else {
      const r = verdict.result,
        line = (c) => `${c.PINNED} pinned, ${c.PULSE} with a pulse, ${c.NEITHER} with neither, ${c.SHORT} too short, ${c.NO_BEAT} with no beat period, ${c.uncovered} without raw samples`;
      console.log(`${sessions.length} session(s) read; ${alone} without a raw stream; ${copies} second copies left out`);
      if (r) {
        console.log(`worn flat runs: ${line(r.runs)}`);
        console.log(`  with beats on both sides: ${line(r.runsWithBeatsOnBothSides)}`);
        console.log(`  the ring reports no finger: ${line(r.runsWithNoFinger)}`);
        console.log(`  the ring reports a finger: ${line(r.runsWithAFinger)}`);
        console.log(`  longest run with a finger ${r.longestRunWithAFingerMs} ms; ${r.runsWithNoFingerWord} run(s) with no reply inside`);
        console.log(`  at the raw level of an empty ring ${r.runsAtTheDarkLevel}, and the ring reports no finger in ${r.darkRunsWithNoFinger} of them`);
        console.log(`  pinned at zero ${r.pinnedAtZero}, pinned for half the run or more ${r.pinnedOverHalf}`);
        console.log(`worn control: ${line(r.wornControl)}`);
        console.log(`finger-off control: ${line(r.fingerOffControl)}`);
      }
      printVerdict(verdict);
      console.log(ruleLine(population));
    }
  }
}
