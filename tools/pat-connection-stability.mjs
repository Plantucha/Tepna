#!/usr/bin/env node
/*
 * tools/pat-connection-stability.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * IS THE PER-CONNECTION OFFSET ACTUALLY CONSTANT WITHIN A CONNECTION?
 * `PAT-RELATIVE-REFRAME` §5 / `PAT-OFFSET-ESTIMATOR-FOLLOWUPS` — the same done-when in two briefs.
 *
 * `pat-align.js:335` states the assumption the dip path rests on:
 *
 *     "the ~2.2 s per-connection BLE offset is CONSTANT within a connection — a within-connection
 *      difference cancels it exactly, which is why `segments` (connection spans) gate runs"
 *
 * That is an ASSUMPTION, not a measurement, and every dip event inherits it. This tool tests it the
 * way both briefs specify: split each connection in half and compare the two halves' lag.
 *
 * WHERE THE CONNECTION BOUNDARIES COME FROM. `*_LINK.csv`, the capture host's sidecar — a PERIODIC
 * status log (~25 s cadence), not an event log, carrying `device;connected;…;link_epoch`. A connection
 * span is a maximal run of consecutive rows sharing one `link_epoch` with `connected=1`.
 *   ⚠️ Boundaries are therefore resolved to ±1 poll (~25 s). That is immaterial when halving a span of
 *   many minutes and fatal when halving a short one, which is the first reason for `--min-span-sec`.
 *   ⚠️ A `session` is NOT a connection. On 2026-08-14 there are 3 sessions and 3 Verity `_PPG.txt`
 *   files, which invites the substitution — but one session spans 12 h, and a BLE link does not
 *   survive that here. Halving a session measures constancy ACROSS reconnects and reports it as
 *   constancy WITHIN a connection, inverting the result. `link_epoch` is the key; nothing else is.
 *
 * WHAT IS MEASURED, and why a difference rather than a level. The nearest-foot lag is only defined
 * modulo one RR (`beat-trains-align-only-mod-rr`), so its LEVEL cannot recover a 2.2 s offset. Its
 * DIFFERENCE between two halves of ONE connection can: a constant offset cancels exactly, so any
 * residual is drift. That is precisely the quantity the assumption claims is zero.
 *
 * ⚠️ BOTH DEVICES MUST BE INSIDE ONE CONNECTION, and this is not a refinement — without it the tool
 * measures the wrong thing. A PAT lag is ECG-to-PPG, so it inherits BOTH links' offsets. Gating only on
 * the Verity's span while pooling H10 beats across the H10's own reconnects injects an ACROSS-reconnect
 * offset into a WITHIN-connection measurement — the identical error the `sessions` warning above is
 * about, one device over. Measured on this corpus: only **8 of 113** Verity spans >= 300 s sit fully
 * inside a single H10 connection, so the unguarded version scores mostly straddled spans. First run
 * without the guard read median |Δ| 110.3 ms over 9 "connections"; that number is not a measurement of
 * this assumption and is retained only as the reason the guard exists.
 *
 *   node tools/pat-connection-stability.mjs <captures-root> [--min-span-sec 300] [--min-beats 60] [--json] [--verdict-sample]
 */
import { readdirSync, existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { loadDsps, ecgRpeakTimes, ppgFootTimes, median } from './pat-matchrate-strict.mjs';
import { isCliEntry, positionalArgs, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { snapshotNights, populationVerdict, notANight, coverageIdentity } from './corpus-scope-core.mjs';
import { readRunsSidecar, validityLine } from './trio-fold-validity.mjs';

/* ── THE VALIDITY SIDECAR RIDES WITH THE STREAM ─────────────────────────────────────────────
   Row 2026-11-02-no-caller-hands-the-shared-pat-foot-extractor-its-sidecar: the foot extractor has
   taken a `runsText` validity sidecar since the PAT foot ports landed, and this caller handed it
   none, so a blanking run the box recorded reached the foot detector as signal — a flat rail is a
   plausible diastole, and no reader could tell it from one. `readRunsSidecar` names which of four
   things happened per stream, and the tally prints beside the numbers: §∅, reduced coverage
   annotates, and an ABSENT sidecar is validity UNKNOWN for that stream, never a clean one. Most of
   this corpus predates the writer, so most streams read `absent` and parse exactly as they did
   before. */
const VALIDITY = {};
const runsOf = (streamPath, stream) => readRunsSidecar(streamPath, stream, { tally: VALIDITY }).runsText;

/* ONE spec, read twice: the guard refuses an undeclared flag with it, and `positionalArgs`
   skips each valued flag's VALUE with it, so a flag written before the positional cannot be
   mistaken for the positional (residue `2026-10-21-a-dash-test-picker-takes-a-valued-flags-value`). */
const ARGV_SPEC = { valued: ['--min-span-sec', '--min-beats', '--device', '--ecg-device'], boolean: ['--json', '--verdict-sample'], positional: true };

const argv = process.argv.slice(2);
/* `process.argv` BELONGS TO WHOEVER IS RUNNING: at module scope this refusal would read the
   IMPORTER's arguments, so it runs for the CLI only (residue
   `2026-10-20-four-argv-adopters-refuse-at-module-scope-and-export`). */
if (isCliEntry(import.meta.url)) refuseUnknownArgvOrExit(argv, ARGV_SPEC, { tool: 'pat-connection-stability' });
const opt = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] != null ? argv[i + 1] : d;
};
const ROOT = positionalArgs(argv, ARGV_SPEC).find((a) => existsSync(a));
const MIN_SPAN = +opt('--min-span-sec', 300) * 1000;
const MIN_BEATS = +opt('--min-beats', 60);
const AS_JSON = argv.includes('--json');
const DEVICE = opt('--device', 'Polar Verity Sense');
const ECG_DEVICE = opt('--ecg-device', 'Polar H10 02849638');

/* Connection spans from the sidecar. Rows are periodic, so a span is a maximal run sharing one
   link_epoch; the span ends at the LAST row of that epoch, not at the next epoch's first row —
   the gap between them is the disconnect, and attributing it to either side would inflate one. */
function connectionSpans(dir, device) {
  const out = [];
  for (const f of readdirSync(dir).filter((x) => /_LINK\.csv$/i.test(x))) {
    const lines = readFileSync(join(dir, f), 'utf8')
      .split('\n')
      .filter((l) => l && !l.startsWith('#'));
    if (!lines.length) continue;
    const hdr = lines[0].split(';').map((h) => h.trim());
    const iT = hdr.indexOf('Phone timestamp'),
      iD = hdr.indexOf('device'),
      iC = hdr.indexOf('connected'),
      iE = hdr.indexOf('link_epoch'),
      iV = hdr.indexOf('event');
    if (iT < 0 || iD < 0 || iC < 0 || iE < 0) continue;
    let cur = null;
    for (const line of lines.slice(1)) {
      const p = line.split(';');
      if (p[iD] !== device) continue;
      /* A row with an `event` stands at the connect itself, before the first periodic row. It would start a span
         earlier than on a night with no such rows, and move which Verity span lies inside an H10 span. */
      if (iV >= 0 && (p[iV] || '').trim()) continue;
      const ep = (p[iE] || '').trim();
      const on = (p[iC] || '').trim() === '1';
      const ms = Date.parse(p[iT] + 'Z'); // floating wall-clock, Clock Contract §1
      if (!isFinite(ms)) continue;
      if (!on || !ep) {
        cur = null;
        continue;
      }
      if (cur && cur.epoch === ep && cur.file === f) cur.t1 = ms;
      else {
        cur = { file: f, epoch: ep, t0: ms, t1: ms };
        out.push(cur);
      }
    }
  }
  return out;
}

const nearestLags = (R, F) => {
  const out = [];
  let j = 0;
  for (const r of R) {
    while (j < F.length - 1 && Math.abs(F[j + 1] - r) <= Math.abs(F[j] - r)) j++;
    out.push(F[j] - r);
  }
  return out;
};

/* ── EXPOSURE AFTER THE DETECTOR'S OWN BASELINE ────────────────────────────────────────────────
   The half-vs-half delta this tool already reports is a per-CONNECTION drift, and pat-align's dip
   detector never sees it: a dip is read against a CENTERED ROLLING MEDIAN over `baselineWinMs`, so
   the quantity the detector is exposed to is `lag − localBaseline`, not `lag − connectionStart`.
   Classifying the drift as "ramp" or "step" would be a PROXY for that exposure. This measures the
   exposure itself, with the detector's own constants, which is strictly more direct: a ramp is
   tracked out by construction and shows up here as a small residual; a step is not and shows up as a
   sustained run. No model selection, no threshold on a shape statistic.
   Mirrors pat-align's DIP_DEFAULTS: centered median over W, |lag−baseline| > MAXEX excluded from the
   baseline input as an artifact (as the detector does), a fabricated event = >= MINBEATS consecutive
   beats at or below −THETA. */
export function baselineExposure(times, lags, opts) {
  const W = (opts && opts.winMs) || 60000,
    THETA = (opts && opts.thetaMs) || 10,
    MINBEATS = (opts && opts.minBeats) || 4,
    MAXEX = (opts && opts.maxExcursionMs) || 120;
  const n = times.length;
  if (n < MINBEATS + 1) return null;
  const res = [];
  let lo = 0,
    hi = 0;
  for (let i = 0; i < n; i++) {
    const t = times[i];
    while (lo < n && times[lo] < t - W / 2) lo++;
    while (hi < n && times[hi] <= t + W / 2) hi++;
    const win = [];
    for (let k = lo; k < hi; k++) win.push(lags[k]);
    if (win.length < 3) {
      res.push(null);
      continue;
    }
    win.sort((a, b) => a - b);
    const base = win.length % 2 ? win[win.length >> 1] : (win[(win.length >> 1) - 1] + win[win.length >> 1]) / 2;
    const r = lags[i] - base;
    /* An excursion beyond MAXEX is a slip/artifact by the detector's own rule, not drift exposure. */
    res.push(Math.abs(r) > MAXEX ? null : r);
  }
  const finite = res.filter((x) => x != null);
  if (finite.length < MINBEATS + 1) return null;
  const abs = finite.map(Math.abs).sort((a, b) => a - b);
  const q = (p) => abs[Math.max(0, Math.min(abs.length - 1, Math.floor(p * (abs.length - 1))))];
  /* Fabricated events: runs of >= MINBEATS consecutive beats at or below −THETA, from the OFFSET
     alone. This is the dip detector's own trigger shape applied to a series with no physiology in
     it, so any run it finds is a dip the baseline did NOT track out. */
  /* ⚠ A RUN BELOW −Θ IS NOT EVIDENCE OF DRIFT. The observable is lag = BLE offset + true PAT, so a
     run against a rolling baseline is exactly what the dip detector is BUILT to find — counting them
     counts real arousals, not fabrications. The two sources separate by SHAPE, not by magnitude:
       · a physiological dip RECOVERS — the level returns to its pre-run baseline within seconds;
       · an offset step PERSISTS — the level stays shifted, because the clock moved and stayed moved.
     So each run is classified by what the level does AFTER it, and only the persisting ones are
     attributable to the offset. This is the discrimination the half-vs-half delta cannot make. */
  let runs = 0,
    cur = 0,
    persists = 0,
    recovers = 0;
  const starts = [];
  for (let i = 0; i < res.length; i++) {
    const r = res[i];
    if (r != null && r <= -THETA) {
      cur++;
      if (cur === MINBEATS) {
        runs++;
        starts.push(i - MINBEATS + 1);
      }
    } else cur = 0;
  }
  for (const st of starts) {
    let e = st;
    while (e < res.length && res[e] != null && res[e] <= -THETA) e++;
    /* Level AFTER the run, over one baseline window, compared with the level BEFORE it. */
    const after = [],
      before = [];
    for (let k = e; k < res.length && times[k] <= times[Math.min(e, res.length - 1)] + W; k++) if (res[k] != null) after.push(lags[k]);
    for (let k = st - 1; k >= 0 && times[k] >= times[st] - W; k--) if (res[k] != null) before.push(lags[k]);
    if (after.length < 3 || before.length < 3) continue;
    const med = (a) => {
      const z = a.slice().sort((x, y) => x - y);
      return z.length % 2 ? z[z.length >> 1] : (z[(z.length >> 1) - 1] + z[z.length >> 1]) / 2;
    };
    /* ⚠ PERSISTENCE THRESHOLD — currently reuses Θ, and that reuse is a CHOICE, not a derivation.
       It has not been pre-registered or sensitivity-tested, so `persists`/`recovers` are reported as
       instrumentation, NOT as a fabrication rate. Do not quote a step fraction from them until the
       threshold is fixed in advance and the fraction is shown stable across it. Two confounds are
       also unaddressed: a slow ramp can shift the before/after medians on its own, and a real arousal
       may be followed by a genuine sustained PAT change — both would read as `persists`. */
    if (Math.abs(med(after) - med(before)) >= THETA) persists++;
    else recovers++;
  }
  return { beats: finite.length, p50: +q(0.5).toFixed(2), p95: +q(0.95).toFixed(2), p99: +q(0.99).toFixed(2), maxAbs: +abs[abs.length - 1].toFixed(2), runs, persists, recovers };
}

function main() {
  loadDsps();
  if (!ROOT) {
    console.error('usage: node tools/pat-connection-stability.mjs <captures-root> [--min-span-sec 300] [--min-beats 60] [--json] [--verdict-sample]');
    process.exit(2);
  }
  /* THE SCORED SET IS THE SNAPSHOT THIS RUN REPORTS, never a second walk. A hand-rolled walk here
     published a pooled median over a set it never named, so a re-tier mid-run narrowed the
     population and the output read the same. `snapshotNights` names the offer once, and the
     re-snapshot after the loop turns a moved population into a SHORTFALL verdict. */
  const popBefore = snapshotNights(ROOT);
  const rows = [];
  for (const night of popBefore.nights) {
    const dir = join(ROOT, night);
    const ecgSpans = connectionSpans(dir, ECG_DEVICE);
    const spans = connectionSpans(dir, DEVICE)
      .filter((s) => s.t1 - s.t0 >= MIN_SPAN)
      // BOTH links unbroken across the span — see the header note.
      .filter((s) => ecgSpans.some((h) => h.t0 <= s.t0 && h.t1 >= s.t1));
    if (!spans.length) {
      rows.push({ night, skip: `no ${DEVICE} connection >= ${MIN_SPAN / 1000}s that also sits inside ONE ${ECG_DEVICE} connection` });
      continue;
    }
    const big = (re) =>
      readdirSync(dir)
        .filter((f) => re.test(f))
        .map((f) => ({ f: join(dir, f), size: statSync(join(dir, f)).size }))
        .sort((a, b) => b.size - a.size)
        .slice(0, 6);
    /* The callback takes the PATH beside the text — the sidecar is named from the path, and only
       this layer holds it. BOTH legs take it now: a string at `ecgRpeakTimes` position two is the
       `_ECGRUNS.txt` bytes, and an object there is still `opts`, so no existing caller moved (row
       2026-11-03-the-ecg-leg-of-the-shared-pat-extractor-takes-no-sidecar, ported 2026-11-05). */
    const parse = (list, fn) =>
      list
        .map((c) => {
          try {
            const r = fn(readFileSync(c.f, 'utf8'), c.f);
            return r && r.t0Ms != null ? r : null;
          } catch {
            return null;
          }
        })
        .filter(Boolean);
    /* AXIS, DECLARED 2026-11-25 for row 2026-09-26-pat-ecg-index-axis-is-not-the-h10-sample-clock.
       This tool names no axis anywhere, so it passes none and inherits the program default.
       INHERITED AXIS IS `counter`. CORRECTED 2026-12-01: this block read `linear` from 2026-11-25,
       and PR #4783 had already moved the shared default on 2026-11-10, owner-accepted. So every
       number here is a counter-axis number, and a later flip of the program default moves them.
       The suite group `pat · ecg-axis · declared` holds this token against the shared default. */
    const E = parse(big(/_ECG\.txt$/i), (text, path) => ecgRpeakTimes(text, runsOf(path, 'ECG')));
    const P = parse(big(/(?:VeritySense|Polar_Sense).*_PPG\.txt$/i), (text, path) => ppgFootTimes(text, runsOf(path, 'PPG')));
    if (!E.length || !P.length) {
      rows.push({ night, skip: `no parseable ECG (${E.length}) / Verity PPG (${P.length})` });
      continue;
    }
    const R = E.flatMap((r) => Array.from(r.times)).sort((a, b) => a - b);
    const F = P.flatMap((r) => Array.from(r.times)).sort((a, b) => a - b);
    const per = [];
    for (const s of spans) {
      const Rs = R.filter((t) => t >= s.t0 && t <= s.t1);
      const Fs = F.filter((t) => t >= s.t0 && t <= s.t1);
      if (Rs.length < MIN_BEATS || Fs.length < MIN_BEATS) continue;
      const mid = s.t0 + (s.t1 - s.t0) / 2;
      const a = nearestLags(
        Rs.filter((t) => t < mid),
        Fs
      );
      const b = nearestLags(
        Rs.filter((t) => t >= mid),
        Fs
      );
      if (a.length < MIN_BEATS / 2 || b.length < MIN_BEATS / 2) continue;
      const ma = median(a),
        mb = median(b);
      /* Exposure the DETECTOR actually sees: whole-connection lags against a centered rolling median,
         not the half-vs-half delta — a ramp is tracked out by construction, a step is not. */
      per.push({
        epoch: s.epoch,
        spanSec: +((s.t1 - s.t0) / 1000).toFixed(0),
        firstMs: +ma.toFixed(1),
        secondMs: +mb.toFixed(1),
        deltaMs: +(mb - ma).toFixed(1),
        nBeats: Rs.length,
        exposure: baselineExposure(Rs, nearestLags(Rs, Fs), {})
      });
    }
    if (!per.length) {
      rows.push({ night, skip: `${spans.length} span(s) >= ${MIN_SPAN / 1000}s but none with >= ${MIN_BEATS} beats of BOTH signals` });
      continue;
    }
    const d = per.map((x) => Math.abs(x.deltaMs)).sort((x, y) => x - y);
    rows.push({ night, nSpans: spans.length, nScored: per.length, medAbsDeltaMs: +median(d).toFixed(1), maxAbsDeltaMs: +d[d.length - 1].toFixed(1), per });
  }
  /* A skipped night scored nothing, so its row carries `ok: false`. `notANight` reads a row's mere
     existence as the read, so an unflagged skip would count as covered. */
  const population = populationVerdict(popBefore, snapshotNights(ROOT), {
    tool: 'tools/pat-connection-stability.mjs',
    evidence: ['tools/pat-connection-stability.mjs']
  });
  const coveredRows = rows.map((r) => ({ night: r.night, ok: !r.skip }));
  const unscored = notANight(popBefore, coveredRows);
  /* THE DIFFERENCE ANSWERS TO THE ARITHMETIC (#4506). The printed count labels MOVEMENT between two
     snapshots, not coverage, so no printed figure goes in here — the identity binds the named set to
     the rows this run scored, and a short difference stops it. */
  coverageIdentity(popBefore, coveredRows, unscored);
  if (AS_JSON) {
    /* Stdout stays ONE JSON document — this tool gets piped into `jq` — so the verdict rides inside
       the tool's own object rather than beside it. */
    console.log(JSON.stringify({ minSpanSec: MIN_SPAN / 1000, minBeats: MIN_BEATS, device: DEVICE, offered: popBefore.n, population, rows }, null, 1));
    return;
  }
  console.log(`Within-connection offset constancy — ${DEVICE}, spans >= ${MIN_SPAN / 1000} s, >= ${MIN_BEATS} beats/half`);
  console.log('The claim under test (pat-align.js:335): the per-connection offset is CONSTANT within a connection.\n');
  console.log('night        spans  scored  med|Δ|   max|Δ|');
  for (const r of rows) {
    if (r.skip) {
      console.log(`${r.night}  ⊘ ${r.skip}`);
      continue;
    }
    console.log(`${r.night}  ${String(r.nSpans).padStart(5)}  ${String(r.nScored).padStart(6)}  ${String(r.medAbsDeltaMs + 'ms').padStart(7)}  ${String(r.maxAbsDeltaMs + 'ms').padStart(7)}`);
  }
  const all = rows.filter((r) => !r.skip).flatMap((r) => r.per.map((p) => Math.abs(p.deltaMs)));
  if (all.length) {
    all.sort((a, b) => a - b);
    /* A p90 over a handful of points is DEFINED and not informative — at n=2 `all[floor(0.9*1)]` is
       the SMALLER of the two, so it prints BELOW the median and reads as reassurance. Withheld rather
       than shown with a caveat: a number on the line gets quoted, a missing one gets questioned. */
    const p90 = all.length >= 10 ? ` · p90 ${all[Math.floor(0.9 * (all.length - 1))].toFixed(1)} ms` : ' · p90 withheld (n < 10)';
    console.log(`\nPOOLED: ${all.length} connection(s) scored · median |Δ| ${median(all).toFixed(1)} ms${p90} · max ${all[all.length - 1].toFixed(1)} ms`);
    if (all.length < 5) {
      console.log(`\n⚠️  n = ${all.length}. This does NOT answer the constancy question — both briefs' done-when asks`);
      console.log('   for >= 5 NIGHTS, and the both-links guard leaves far fewer scorable connections than');
      console.log('   spans. Report the shortfall, not the median.');
    } else {
      console.log('Read |Δ| against the ±90 ms PAT tolerance: a drift comparable to it means the constancy');
      console.log('assumption is doing real work and is wrong; well under it means the assumption holds.');
    }
  } else console.log('\nno connection scored — nothing measured, and that is not a pass.');
  /* A STABILITY VERDICT IS NOT A COVERAGE FIGURE (residue
     `2026-12-08-nine-tools-print-a-stability-verdict-as-a-coverage-figure`). `populationVerdict`
     counts the nights that STAYED in the root between the two snapshots, and never the nights this
     run covered. `tools/tch-multinight.mjs` carries the first repair of this sentence. */
  console.log(
    `\nroot stability: ${population.status} — ${population.population.checked} of ${population.population.eligible} night(s) stayed in the root through the run` +
      (population.reason ? `\n  ${population.reason}` : '')
  );
  console.log(`offered but not scored: ${unscored.length ? unscored.join(', ') : 'none'}`);
  /* §🧾 NAMES THE OBJECT AS THE API and the prose as the explanation. This run published the
     sentence and kept the object to itself, so no reader could take the population machine-readably
     — the same defect the reference validator carried. */
  console.log('POPULATION ' + JSON.stringify(population));
  const validity = validityLine(VALIDITY);
  if (validity) console.log('  ' + validity);
}

/* The corpus-free sample the adoption gate runs: the shape this tool reports when the population
   held still across the run. Synthetic snapshots, so the sample stays runnable where the captures
   are absent — which is where both the gate and CI run it. */
function verdictSample() {
  const at = '2026-10-22T00:00:00Z';
  const nights = ['2026-06-11', '2026-06-12', '2026-06-13'];
  const snap = { ok: true, root: ROOT_SAMPLE, reason: null, n: nights.length, nights, digest: null, maxCtimeMs: null, at };
  return populationVerdict(snap, snap, { tool: 'tools/pat-connection-stability.mjs', evidence: ['tools/pat-connection-stability.mjs'], at });
}

const ROOT_SAMPLE = '/srv/data/tepna-corpus/smoketest-captures';

/* The sample dispatch sits ABOVE main(), because main() refuses an absent captures root with exit 2
   and both the adoption gate and CI run where that root is absent. */
const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI && argv.includes('--verdict-sample')) {
  console.log(JSON.stringify(verdictSample(), null, 2));
} else if (IS_CLI) main();
export { connectionSpans, nearestLags, main, verdictSample };
