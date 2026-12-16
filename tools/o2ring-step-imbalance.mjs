#!/usr/bin/env node
/*
 * tools/o2ring-step-imbalance.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * O2RING-FRAME-SAMPLE-LOCK-FOLLOWUPS §2 — does the step imbalance track the POLL INTERVAL?
 *
 * §7.2 explains the observed 159/180 split of `duration_s` steps as a beat between the ring's
 * 1.00346 s "second" and the ~1.0028 s poll interval — but only QUALITATIVELY. §2 asks for the
 * prediction: if that model is right, `steps_ahead − steps_flat` must track the poll interval, and the
 * corpus holds sessions at different cadences to test it against. A model that predicted the ratio
 * would turn §7.2 from an explanation into a measurement.
 *
 * It does not. See the header of the brief's §2 entry for the result; this tool is how to re-derive it.
 *
 * ⚠ THE FILTER IS THE WHOLE EXPERIMENT. Most OXYFRAME sessions in the corpus have `duration_s` that
 * NEVER ADVANCES — the ring was idle or disconnected, every step is 0, and the imbalance is a
 * degenerate −1.0. Left in, they swamp the signal and produce a confident correlation of nothing: the
 * first run of this analysis reported r = −0.213 over 164 "sessions", of which 109 were flat lines.
 * A session contributes only if a MAJORITY of its steps are +1, i.e. the counter was actually running.
 *
 * Clock Contract: the phone stamp is parsed by explicit regex → Date.UTC components, never Date.parse.
 *
 * Usage: node tools/o2ring-step-imbalance.mjs <capture-dir> [<capture-dir> ...]
 * ═══════════════════════════════════════════════════════════════════════════════════════════ */
import fs from 'node:fs';
import path from 'node:path';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';

/* `process.argv` BELONGS TO WHOEVER IS RUNNING: at module scope this refusal would read the
   IMPORTER's arguments, so it runs for the CLI only (residue
   `2026-10-20-four-argv-adopters-refuse-at-module-scope-and-export`). */
const CLI = isCliEntry(import.meta.url);
if (CLI) refuseUnknownArgvOrExit(process.argv.slice(2), { positional: true, boolean: ['--selftest'] }, { tool: 'o2ring-step-imbalance' });

/* The ring's own second, from §7.2. Named so the prediction below is not a magic literal.
   ⚠️ ONE NIGHT, AND NOT TYPICAL (DEVICE-RATE-TRUTH §3, corrected 2026-08-06). This describes the ring's
   DURATION COUNTER — a separate RC-class timebase — and NOT its sample clock, which is crystal-exact at
   125.000000 Hz (32 MHz ÷ 8 ÷ 32000, an AFE4403 with no internal RC). Across 44 sessions the counter's
   error is median +540 ppm, range −314 … +4282; −3446 ppm (1.00346 s) is the reference night and sits
   outside that range, with the opposite sign to the median. So the prediction below is a SANITY CHECK
   against one session's geometry, not a calibration: read a large |imbalance| as "this session's counter
   differs from the reference night", never as sample loss, and never re-fit this constant. */
const RING_SECOND_S = 1.00346;

/* A session shorter than this, in READ rows, is too short to characterise a cadence. */
const MIN_ROWS = 1500;

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const median = (a) => {
  const s = a.slice().sort((x, y) => x - y);
  return s.length ? s[s.length >> 1] : null;
};

/* One OXYFRAME text → one session row, or the named reason it is excluded.

   WXT-11 (Shrike 813 S1): A ROW THE READER DROPS IS AN ABSENT SAMPLE, NEVER A COUNTER STEP. The old loop
   appended the stamp and the duration only for a readable row, so a dropped row left one gap in both
   series. The step across it was 2, and `ahead` counted it: absence scored as drift, always in the
   ahead direction. Now no step and no poll interval spans a dropped row, and the row carries the count.

   WXT-11 (Shrike 813 F1): the two exclusions are two causes. `short` is a session under MIN_ROWS read
   rows; `never-advanced` is a counter that advanced on less than half its steps. */
export function sessionOf(text) {
  const lines = String(text).split('\n');
  let kept = 0,
    dropped = 0,
    prev = null,
    gap = false;
  const steps = [],
    dts = [];
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const p = lines[i].split(';');
    const m = p.length >= 3 ? /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/.exec(p[0]) : null;
    const d = m ? Number(p[1]) : Number.NaN;
    if (!m || !Number.isInteger(d)) {
      dropped++;
      gap = true;
      continue;
    }
    const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], m[7] ? +m[7].padEnd(3, '0') : 0);
    if (prev && !gap) {
      steps.push(d - prev.d);
      dts.push((t - prev.t) / 1000);
    }
    prev = { t, d };
    gap = false;
    kept++;
  }
  if (kept < MIN_ROWS) return { excluded: 'short', kept, dropped };
  const one = steps.filter((s) => s === 1).length;
  // THE FILTER — see the header. A counter that never advanced is not a cadence measurement.
  if (!steps.length || one < 0.5 * steps.length) return { excluded: 'never-advanced', kept, dropped };
  const ahead = steps.filter((s) => s >= 2).length,
    flat = steps.filter((s) => s === 0).length;
  return { poll: median(dts), imbalance: (ahead - flat) / steps.length, ahead, flat, n: steps.length, kept, dropped };
}

/* The correlation and the two-way split over the usable rows.
   WXT-11 (Shrike 813 F3): a zero-variance list has no r. It is `null`, never a printed `NaN`.
   WXT-11 (Shrike 813 F2): the cut is the MEDIAN poll, the statistic the rest of the file uses. The old
   midpoint of the extremes moved with one slow session. */
export function summarise(rows) {
  const xs = rows.map((r) => r.poll),
    ys = rows.map((r) => r.imbalance);
  const mx = mean(xs),
    my = mean(ys);
  let num = 0,
    dx = 0,
    dy = 0;
  for (let i = 0; i < xs.length; i++) {
    num += (xs[i] - mx) * (ys[i] - my);
    dx += (xs[i] - mx) ** 2;
    dy += (ys[i] - my) ** 2;
  }
  /* A constant list has no variance. Floating-point means leave a residue on `dx`/`dy`, so test the values. */
  const constant = (a) => a.every((v) => v === a[0]);
  const r = constant(xs) || constant(ys) ? null : num / Math.sqrt(dx * dy);
  const cut = median(xs);
  return {
    r,
    cut,
    lo: rows.filter((v) => v.poll < cut),
    hi: rows.filter((v) => v.poll >= cut),
    min: Math.min(...xs),
    max: Math.max(...xs)
  };
}

function main(dirs) {
  if (!dirs.length) {
    console.error('usage: node tools/o2ring-step-imbalance.mjs <capture-dir> [<capture-dir> ...]');
    return 2;
  }
  const rows = [];
  const excluded = { short: 0, 'never-advanced': 0 };
  let scanned = 0,
    unreadable = 0,
    keptRows = 0,
    droppedRows = 0;
  for (const d of dirs) {
    let names;
    try {
      names = fs.readdirSync(d);
    } catch {
      continue;
    }
    for (const f of names.filter((x) => /Wellue_O2Ring-S_.*_OXYFRAME\.txt$/.test(x))) {
      scanned++;
      let txt;
      try {
        txt = fs.readFileSync(path.join(d, f), 'utf8');
      } catch {
        unreadable++;
        continue;
      }
      const r = sessionOf(txt);
      keptRows += r.kept;
      droppedRows += r.dropped;
      if (r.excluded) excluded[r.excluded]++;
      else rows.push(r);
    }
  }
  const exclLine = `EXCLUDED ${excluded.short + excluded['never-advanced'] + unreadable} (${excluded.short} under ${MIN_ROWS} read rows · ${excluded['never-advanced']} duration_s advanced on under half its steps${unreadable ? ` · ${unreadable} file(s) unreadable` : ''})`;
  const dropLine = `rows dropped ${droppedRows} of ${keptRows + droppedRows} (an unreadable row breaks the step series; no step spans it)`;
  if (rows.length < 3) {
    console.log(`only ${rows.length} usable session(s) of ${scanned} — need OXYFRAME files whose duration_s actually advances`);
    console.log(`  ${exclLine}\n  ${dropLine}`);
    return 1;
  }
  const S = summarise(rows);
  console.log(`▸ O2Ring duration_s step imbalance vs poll interval (§2)\n`);
  console.log(`  sessions scanned ${scanned} · usable ${rows.length} · ${exclLine}`);
  console.log(`  ${dropLine}`);
  console.log(`  poll range ${S.min.toFixed(5)}–${S.max.toFixed(5)} s · split at the median poll ${S.cut.toFixed(5)} s\n`);
  for (const [lab, grp] of [
    ['low ', S.lo],
    ['high', S.hi]
  ]) {
    if (!grp.length) {
      console.log(`  ${lab} poll: no session (n=0) — every usable session sits on the other side of the median`);
      continue;
    }
    const p = mean(grp.map((v) => v.poll));
    console.log(
      `  ${lab} poll ${p.toFixed(5)} s (n=${grp.length}): observed ${mean(grp.map((v) => v.imbalance))
        .toFixed(5)
        .padStart(9)}   model ${(p / RING_SECOND_S - 1).toFixed(5).padStart(9)}`
    );
  }
  if (S.r === null) {
    console.log(`\n  Pearson r(poll, imbalance): none — the poll or the imbalance has zero variance over ${rows.length} session(s), so no correlation was measured`);
    return 2;
  }
  console.log(`\n  Pearson r(poll, imbalance) = ${S.r.toFixed(3)} (n=${rows.length})`);
  console.log('  The §7.2 beat model predicts imbalance = poll/1.00346 − 1, i.e. a SIGN CHANGE across');
  console.log('  this poll range. If observed stays one sign and ~10x smaller, the model does not');
  console.log('  predict the ratio and §7.2 stays an explanation rather than a measurement.');
  return 0;
}

/* ── selftest: synthetic OXYFRAME text only, no corpus file ─────────────────────────────────────── */
function selftest() {
  let ran = 0;
  const ck = (name, got, want) => {
    ran++;
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      console.error(`✕ ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
      process.exit(1);
    }
  };
  const t0 = Date.UTC(2026, 0, 1, 22, 0, 0);
  const stamp = (ms) => new Date(ms).toISOString().slice(0, 23);
  /* n rows, one per 1.003 s, duration_s from `durOf(i)`; `bad` maps a row index to a broken row. */
  const text = (n, durOf, bad = {}) => {
    const out = ['time;duration_s;spo2'];
    for (let i = 0; i < n; i++) out.push(bad[i] !== undefined ? bad[i] : `${stamp(t0 + i * 1003)};${durOf(i)};97`);
    return `${out.join('\n')}\n`;
  };
  const clean = sessionOf(text(1600, (i) => i));
  ck('a clean session has no drop and no imbalance', [clean.dropped, clean.ahead, clean.flat, clean.n], [0, 0, 0, 1599]);
  const badDur = sessionOf(text(1600, (i) => i, { 800: `${stamp(t0 + 800 * 1003)};x;97` }));
  ck('a dropped duration is an absent sample, not an ahead step (Shrike 813 S1)', [badDur.dropped, badDur.ahead, badDur.imbalance], [1, 0, 0]);
  ck('…and no step spans the gap', badDur.n, 1597);
  const badStamp = sessionOf(text(1600, (i) => i, { 900: 'garbled;900;97' }));
  ck('a dropped stamp is an absent sample too', [badStamp.dropped, badStamp.ahead, badStamp.imbalance], [1, 0, 0]);
  const realAhead = sessionOf(text(1600, (i) => (i < 800 ? i : i + 1)));
  ck('a real counter jump still counts ahead', [realAhead.dropped, realAhead.ahead], [0, 1]);
  ck('a short session is excluded as short (Shrike 813 F1)', sessionOf(text(1400, (i) => i)).excluded, 'short');
  ck('…counted on READ rows, so drops can make it short', sessionOf(text(1501, (i) => i, { 10: 'x;y;z', 20: 'bad' })).excluded, 'short');
  ck('a counter that never advanced is excluded under its own name', sessionOf(text(1600, () => 0)).excluded, 'never-advanced');
  const row = (poll, imbalance) => ({ poll, imbalance });
  ck('zero variance has no r — null, never NaN (Shrike 813 F3)', summarise([row(1, 0.1), row(1.1, 0.1), row(1.2, 0.1)]).r, null);
  const S = summarise([row(1.0, 0), row(1.1, 0.01), row(1.2, 0.02), row(1.3, 0.03), row(9, 0.04)]);
  ck('the cut is the median poll, not the midpoint (Shrike 813 F2)', [S.cut, S.lo.length, S.hi.length], [1.2, 2, 3]);
  ck('a correlated list has a real r', S.r > 0, true);
  console.log(`all ${ran} selftests passed`);
  return 0;
}

if (CLI) process.exit(process.argv.includes('--selftest') ? selftest() : main(process.argv.slice(2).filter((a) => !a.startsWith('--'))));
