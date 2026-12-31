#!/usr/bin/env node
// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
//
// edge-settle.mjs — where does each sensor's signal settle at the start and the end of a session,
// and where is the one window that every sensor covers with clean signal?
//
// Owner, 2026-10-17: "find floor for start session jitter and end session jitter … start compute on
// exactly same start and end point, that all sensors produce clear signal". The answer is measured,
// never a fixed cut: a fixed 5-min cut throws away minutes on a night that is clean in 10 s and is
// still short on a night that is not. OxyDex's `trimSensorWarmup` already rejects a fixed window for
// the same reason.
//
// INPUT is the trio node exports (`uploads/trio/<night>/<Node>_<night>.node-export.json`), never the
// raw streams. They already carry the per-beat series with a quality flag on every beat:
//   ECGDex `timeseries.rr`   tSec[] · corrected[] · conf[]   (Pan–Tompkins beats, Malik-corrected)
//   PpgDex `timeseries.ppi`  tSec[] · corrected[] · conf[]   (3-LED consensus beats)
//   OxyDex `timeseries.spo2` + `.hr` at 1 Hz, null = no sample
//
// METHOD (every constant pre-stated below, none fitted to the data it judges):
//   1. Cut each sensor's recording into BIN_S bins from its own startEpochMs.
//   2. A beat bin is clean when it holds ≥ BEAT_MIN_PER_BIN beats and ≥ BEAT_CLEAN_SHARE of them are
//      uncorrected with conf ≥ CONF_MIN. An O2Ring bin is clean when ≥ OXY_MIN_PER_BIN seconds carry
//      both SpO₂ and HR.
//   3. The START settle is the first bin that opens a run of CLEAN_RUN_S clean seconds. The END
//      settle is the time from the last bin that closes such a run to the end of the recording.
//   4. An edge longer than LATE_WEAR_S is not settling. It is a sensor put on late or come off, and
//      it is EXCLUDED from the settle distribution with the reason `late-wear` (counted, never hidden).
//   5. The common window of a night is MAX(settled starts) → MIN(settled ends) over the sensors
//      present, on the floating wall clock (Clock Contract §1).
//
// §∅: a sensor with no clean run reads `null` with the reason `never-clean`, never 0. A night
// without a sensor's export has no row for that sensor; it is not a zero-length settle.
//
// POPULATION — the fold's own stamp, read and never inferred. `tools/trio-batch.mjs` writes
// `.trio-stamp` into a night directory only when the fold completed there, and a night the fold
// REJECTS keeps whatever exports it held from whenever it last passed (residue
// `2026-10-12-rejected-trio-nights-keep-exports-no-fold-rewrites`: 57 such nights hold 80 exports
// whose code era is unrecorded). Walking the directory pools the two: measured 2026-10-20, that
// moved two of the six floors this tool feeds — PPG start p95 280 s against 270 s, O2Ring end
// 40 s against 50 s. So the default population is the STAMPED nights, the unstamped ones are
// counted and named rather than dropped silently, and `--all-nights` restores the pooled walk for
// anyone who wants the old number. `tools/tch-multinight.mjs` reads the same stamp for the same
// reason.
//
// The verdict asks one pre-stated question: does the 90th percentile of each sensor's settle, at
// each edge, stay inside the floor the nodes apply (`DexKernel.EDGE_SETTLE`) plus one bin? A device
// or a firmware that settles slower turns it red, and the floors are then measured again
// (EDGE-SETTLE-FLOOR-2026-10-18 item 8). Git tracks no fold since 2026-12-30, so `npm run check` runs
// the self-test only. The tripwire needs a fold folder: `--root <dir>` or `TEPNA_TRIO_DIR`.
//
// A CUT EXPORT. ECGDex and PpgDex cut each edge at its floor, so their beats start at the floor and cannot
// show the settle time. The fold measures the uncut record and writes `recording.edgeSettle.measured`, and
// this tool judges that number. A cut export without it reads NOT_APPLICABLE (`floor-applied`) and is
// excluded: the delay after the cut is printed, and it is never compared with the limit.
//
//   node tools/edge-settle.mjs                 # report over the corpus (uploads/trio)
//   node tools/edge-settle.mjs --nights        # plus one line per night
//   node tools/edge-settle.mjs --json          # the full report as JSON
//   node tools/edge-settle.mjs --root <dir>    # another export tree
//   node tools/edge-settle.mjs --all-nights    # pool the fold-rejected nights too (not the floor population)
//   node tools/edge-settle.mjs --verdict-sample  # the tepna.verdict/1 object, corpus-free
//   node tools/edge-settle.mjs --selftest

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './argv-guard.mjs';
import { trackedUploadPath } from './regen-goldens-core.mjs';
import { trioFoldDir } from './trio-dir.mjs';
import { BEAT_CLEAN_SHARE, BEAT_MIN_PER_BIN, BIN_S, CLEAN_RUN_S, CONF_MIN, LATE_WEAR_S, OXY_MIN_PER_BIN, beatBins, oxyBins, settleEdges } from './edge-settle-core.mjs';
import { coverageIdentity, gitCommitOf, notANight, populationVerdict, ruleLine, snapshotNights } from './corpus-scope-core.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const req = createRequire(import.meta.url);
const Verdict = req('../verdict.js');
/* The floors the nodes apply. Read from the table, so a moved floor moves this gate with it. */
req('../kernel-constants.js');
const FLOORS = globalThis.DexKernel.EDGE_SETTLE;

/** The settle floor of one leg, in seconds, from the shared table. */
export const floorOf = (key, edge) => FLOORS[key][edge === 'start' ? 'startSec' : 'endSec'];
/* A floored export holds no beat inside the floor, so its settle reads the floor itself, or one bin
   more when the floor ends inside a bin. The limit allows that one bin. */
export const limitOf = (key, edge) => floorOf(key, edge) + BIN_S;
export const MIN_NIGHTS = 20;
export const FLOOR_APPLIED = 'floor-applied';
export const FLOOR_LOST = 'floor-lost-in-scrub';
/** Did the node cut this export at its floors? READ FROM THE EXPORT, never inferred from the first beat.
    `recording.edgeSettle` states it. An export whose scrub deleted that key cannot say, and it names the
    key in `schema.scrubDropped`: that is `floor-lost-in-scrub`, which no reader may take for "no floor". */
export function floorStateOf(exp) {
  const es = exp?.recording?.edgeSettle;
  if (es) return es.applied === true ? { state: FLOOR_APPLIED, startS: es.startFloorSec, endS: es.endFloorSec } : null;
  const lost = exp?.schema?.scrubDropped;
  return Array.isArray(lost) && lost.includes('recording.edgeSettle') ? { state: FLOOR_LOST, startS: null, endS: null } : null;
}

export const SENSORS = [
  { key: 'ecg', node: 'ECGDex', series: 'rr' },
  { key: 'ppg', node: 'PpgDex', series: 'ppi' },
  { key: 'oxy', node: 'OxyDex', series: null }
];

/** One sensor's export → its row. */
export function sensorRow(sensor, exp) {
  const t0Ms = exp?.recording?.startEpochMs;
  if (!Number.isFinite(t0Ms)) return { sensor: sensor.key, t0Ms: null, reason: 'no-start-stamp' };
  const ts = exp.timeseries || {};
  let clean;
  if (sensor.series) {
    const s = ts[sensor.series];
    const durS = exp.recording.durSec;
    if (!s || !Array.isArray(s.tSec) || !Number.isFinite(durS)) return { sensor: sensor.key, t0Ms, reason: 'no-beat-series' };
    clean = beatBins(s, durS);
  } else {
    if (!ts.spo2?.values || !ts.hr?.values) return { sensor: sensor.key, t0Ms, reason: 'no-1hz-series' };
    clean = oxyBins(ts.spo2.values, ts.hr.values);
  }
  /* OxyDex publishes its 1 Hz series over the whole record and cuts only what it computes from it, so
     that leg is never a cut export. */
  const floor = sensor.series ? floorStateOf(exp) : null;
  const seen = settleEdges(clean);
  /* The fold measured this record before the cut. That number is the one the limit was set on; the edges
     of the cut series ride beside it as `afterCut` and are never judged. */
  const m = floor && floor.state === FLOOR_APPLIED ? exp.recording.edgeSettle.measured : null;
  const afterCut = floor ? seen : null;
  const measured = !!m;
  const spanS = m ? m.spanS : clean.length * BIN_S;
  const e = m ? (m.startS == null || m.endS == null ? null : m) : seen;
  if (!e) return { sensor: sensor.key, t0Ms, spanS, startS: null, endS: null, reason: (m && m.reason) || 'never-clean', floor, measured, afterCut };
  return {
    sensor: sensor.key,
    t0Ms,
    spanS,
    floor,
    measured,
    afterCut,
    startS: e.startS,
    endS: e.endS,
    startLate: e.startS > LATE_WEAR_S,
    endLate: e.endS > LATE_WEAR_S,
    settledStartMs: t0Ms + e.startS * 1000,
    settledEndMs: t0Ms + (spanS - e.endS) * 1000,
    reason: null
  };
}

/** The rows of one night → its common window, or null with a reason. */
export function commonWindow(rows) {
  const ok = rows.filter((r) => r.settledStartMs != null);
  if (ok.length < 2) return { startMs: null, endMs: null, reason: ok.length ? 'one-sensor' : 'no-clean-sensor' };
  const s = ok.reduce((a, r) => (r.settledStartMs > a.settledStartMs ? r : a));
  const e = ok.reduce((a, r) => (r.settledEndMs < a.settledEndMs ? r : a));
  const t0 = rows.filter((r) => Number.isFinite(r.t0Ms)).map((r) => r.t0Ms);
  const base = {
    sensors: ok.map((r) => r.sensor),
    startBoundBy: s.sensor,
    endBoundBy: e.sensor,
    deviceStartSpreadS: t0.length > 1 ? (Math.max(...t0) - Math.min(...t0)) / 1000 : null
  };
  if (e.settledEndMs <= s.settledStartMs) return { ...base, startMs: null, endMs: null, reason: 'no-overlap' };
  return { ...base, startMs: s.settledStartMs, endMs: e.settledEndMs, spanS: (e.settledEndMs - s.settledStartMs) / 1000, reason: null };
}

const quantile = (a, p) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};
const dist = (a) => ({ n: a.length, p50: quantile(a, 0.5), p90: quantile(a, 0.9), p95: quantile(a, 0.95), max: a.length ? Math.max(...a) : null });

/** Night rows → per-sensor, per-edge distributions with the exclusions counted. */
export function summarize(nights) {
  const out = {};
  for (const { key } of SENSORS) {
    const rows = nights.map((n) => n.rows.find((r) => r.sensor === key)).filter(Boolean);
    const edge = (name, late) => {
      /* A leg the node already cut holds no beat inside its floor, so the search for the first clean
         minute starts again AT the floor. Its number is a delay after the cut, and the limit was set
         on times before the cut. The two are not compared: the leg leaves `settle`, it is counted, and
         the delay rides beside it. */
      const open = rows.filter((r) => !r.floor || r.measured);
      const cut = rows.filter((r) => r.floor && r.floor.state === FLOOR_APPLIED);
      const after = cut.filter((r) => r.afterCut && Number.isFinite(r.floor[name]) && r.afterCut[name] <= LATE_WEAR_S);
      const settle = open.filter((r) => r[name] != null && !r[late]).map((r) => r[name]);
      return {
        eligible: rows.length,
        neverClean: open.filter((r) => r.reason === 'never-clean').length,
        noSeries: open.filter((r) => r.reason && r.reason !== 'never-clean').length,
        lateWear: open.filter((r) => r[late]).length,
        floored: cut.filter((r) => !r.measured).length,
        floorLost: rows.filter((r) => r.floor && r.floor.state === FLOOR_LOST).length,
        delayAfterFloor: dist(after.map((r) => r.afterCut[name] - r.floor[name])),
        measuredBeforeCut: cut.filter((r) => r.measured).length,
        settle: dist(settle)
      };
    };
    out[key] = { start: edge('startS', 'startLate'), end: edge('endS', 'endLate') };
  }
  const cw = nights.map((n) => n.common).filter((c) => c.sensors && c.sensors.length >= 2);
  const spread = cw.map((c) => c.deviceStartSpreadS).filter((v) => v != null);
  const tally = (k) => {
    const a = {};
    for (const c of cw) a[c[k]] = (a[c[k]] || 0) + 1;
    return a;
  };
  out.common = {
    nights: cw.length,
    withWindow: cw.filter((c) => c.startMs != null).length,
    noOverlap: cw.filter((c) => c.reason === 'no-overlap').length,
    deviceStartSpreadS: dist(spread),
    startBoundBy: tally('startBoundBy'),
    endBoundBy: tally('endBoundBy')
  };
  return out;
}

/** Summary → one tepna.verdict/1. Pre-stated: p90 settle ≤ the leg's floor + one bin. Each floor
    is the p95 of its population, so about 5 % of nights settle later by design. A p90 past the floor
    says that more than 10 % do: a device or a firmware settles slower, and the floor is owed again.
    `excludedLegs` carries the legs this run refused to measure — one per (sensor row, edge) on a
    night the fold never folded — so `checked + excluded = eligible` still describes the whole tree
    and an unstamped night is counted rather than vanishing from the population. */
export function verdictOf(summary, evidence, at, excludedLegs = 0) {
  const legs = [];
  for (const { key } of SENSORS) for (const edge of ['start', 'end']) legs.push({ key, edge, ...summary[key][edge] });
  const powered = legs.filter((l) => l.settle.n >= MIN_NIGHTS);
  /* NOT_APPLICABLE per leg: the nodes cut it at its floor, and too few uncut nights are left to judge.
     A leg with MIN_NIGHTS uncut nights keeps its limit, whatever number of cut nights stands beside it. */
  const cutLeg = (l) => l.floored > 0 && l.settle.n < MIN_NIGHTS;
  const bound = legs.filter((l) => !cutLeg(l));
  const floorLost = legs.reduce((a, l) => a + l.floorLost, 0);
  const over = powered.filter((l) => l.settle.p90 > limitOf(l.key, l.edge));
  const eligible = legs.reduce((a, l) => a + l.eligible, 0) + excludedLegs;
  const checked = legs.reduce((a, l) => a + l.settle.n, 0);
  let status = 'PASS';
  let reason = null;
  if (over.length) {
    status = 'FAIL';
    reason = over.map((l) => `${l.key} ${l.edge} p90 ${l.settle.p90} s > floor ${floorOf(l.key, l.edge)} s + one ${BIN_S} s bin; measure the floors again`).join('; ');
  } else if (floorLost) {
    /* Loud on purpose: an export that lost its floor statement reads exactly like a late sensor. */
    status = 'UNKNOWN';
    reason = `${floorLost} leg(s) lost recording.edgeSettle in the export scrub, so nothing says if the node cut them (${FLOOR_LOST}); fold those nights again`;
  } else if (legs.some(cutLeg) && bound.every((l) => l.eligible === 0)) {
    status = 'NOT_APPLICABLE';
    reason = `${FLOOR_APPLIED}: the nodes cut ${legs.reduce((a, l) => a + l.floored, 0)} leg(s) at their floors, and a cut export cannot show the settle time before the cut`;
  } else if (!checked) {
    status = 'NOT_RUN';
    reason = 'no sensor export was found under the root';
  } else if (powered.length < bound.length) {
    status = 'UNDERPOWERED';
    /* The cause rides beside the shortfall (Shrike 563-2): a leg short because a file could not be
       read said only `n=19 < 20`, and the reader had nothing to chase. */
    reason = bound
      .filter((l) => l.settle.n < MIN_NIGHTS)
      .map((l) => `${l.key} ${l.edge} n=${l.settle.n} < ${MIN_NIGHTS}${l.noSeries ? ` (${l.noSeries} unreadable)` : ''}`)
      .join('; ');
  }
  /* THE DECIDING OBJECT CARRIES THE COMMIT (Shrike 563-4). It said `not stamped by this tool` while
     the population object of the same run carried the HEAD sha. */
  const head = gitCommitOf();
  /* `excluded` DECOMPOSES (Shrike 563-3). It folded never-clean, late wear, unreadable and unfolded
     legs into one number, so the verdict could not say how many legs were unreadable. */
  const sum = (k) => legs.reduce((a, l) => a + l[k], 0);
  const excludedBy = { neverClean: sum('neverClean'), lateWear: sum('lateWear'), noSeries: sum('noSeries'), floorApplied: sum('floored'), floorLost, unfoldedLegs: excludedLegs };
  return Verdict.make({
    gate: 'edge-settle',
    status,
    population: { checked, eligible, excluded: eligible - checked },
    criterion: { name: 'edge_settle_p90_past_floor_s', threshold: BIN_S, unit: 's', direction: 'lte' },
    /* The contract gives NOT_APPLICABLE and NOT_RUN no result; the report prints the delays. */
    result:
      status === 'NOT_APPLICABLE' || status === 'NOT_RUN'
        ? null
        : {
            legs: legs.map((l) => ({
              sensor: l.key,
              edge: l.edge,
              floorS: floorOf(l.key, l.edge),
              status: cutLeg(l) ? 'NOT_APPLICABLE' : l.settle.n < MIN_NIGHTS ? 'UNDERPOWERED' : over.includes(l) ? 'FAIL' : 'PASS',
              ...(cutLeg(l) ? { reason: FLOOR_APPLIED } : {}),
              ...l.settle,
              lateWear: l.lateWear,
              neverClean: l.neverClean,
              noSeries: l.noSeries,
              floored: l.floored,
              delayAfterFloor: l.delayAfterFloor
            })),
            excludedBy,
            common: summary.common,
            nights: summary.nights
          },
    evidence,
    reason,
    producedBy: head.commit
      ? { tool: 'tools/edge-settle.mjs', commit: head.commit }
      : { tool: 'tools/edge-settle.mjs', commit: null, commitReason: head.reason || 'no HEAD to attribute this object to' },
    at
  });
}

/** The exit code a caller reads (Shrike 563-1): 0 PASS or NOT_APPLICABLE, 2 NOT_RUN (nothing examined),
    1 any other status. `main` used to return nothing, so a measured FAIL exited 0. */
export const exitCodeOf = (status) => (status === 'PASS' || status === 'NOT_APPLICABLE' ? 0 : status === 'NOT_RUN' ? 2 : 1);

/** Scanned nights → the measured population, the nights left out, and the legs that leaves
    unmeasured. The fold's stamp decides it: a night `tools/trio-batch.mjs` never folded keeps the
    exports of whenever it last passed, so measuring it pools two code eras. `pooled` restores the
    old walk over every directory and then excludes nothing, because nothing was left out. */
export function partition(scanned, pooled) {
  const unstamped = scanned.filter((n) => !n.hasStamp);
  return {
    nights: pooled ? scanned : scanned.filter((n) => n.hasStamp),
    unstamped,
    /* Two legs per sensor row — a start and an end — so the count stays in the verdict's units. */
    excludedLegs: pooled ? 0 : unstamped.reduce((a, n) => a + n.rows.length, 0) * 2
  };
}

/** One night directory → { night, rows, common, hasStamp }. Reads one export at a time (lazy-load rule). */
export function readNight(dir, night) {
  const rows = [];
  for (const s of SENSORS) {
    const p = join(dir, `${s.node}_${night}.node-export.json`);
    if (!existsSync(p)) continue;
    let exp;
    try {
      exp = JSON.parse(readFileSync(p, 'utf8'));
    } catch {
      rows.push({ sensor: s.key, t0Ms: null, reason: 'unreadable-export' });
      continue;
    }
    rows.push(sensorRow(s, exp));
  }
  /* Read, not inferred: the fold's own completion stamp, exactly as `tools/tch-multinight.mjs`
     reads it. `.trio-stamp` is deliberately not `*.json`, so no export glob can pick it up. */
  return { night, rows, common: commonWindow(rows), hasStamp: existsSync(join(dir, '.trio-stamp')) };
}

function selftest() {
  let ran = 0;
  const eq = (a, b, m) => {
    ran++;
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`selftest assertion broke: ${m}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
  };
  // a clean run of exactly 60 s from bin 3 → start 30 s; the tail is clean to the end → end 0 s
  eq(settleEdges([0, 0, 0, 1, 1, 1, 1, 1, 1, 1].map(Boolean)), { startS: 30, endS: 0, spanS: 100 }, 'start edge');
  eq(settleEdges([1, 1, 1, 1, 1, 1, 0, 0].map(Boolean)), { startS: 0, endS: 20, spanS: 80 }, 'end edge');
  eq(settleEdges([1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1].map(Boolean)), null, 'no 60 s run is never-clean, not 0');
  // beats: 60 bpm, the first 20 s corrected → bins 0 and 1 dirty
  const tSec = Array.from({ length: 120 }, (_, i) => i + 0.5);
  const s = { tSec, corrected: tSec.map((t) => (t < 20 ? 1 : 0)), conf: tSec.map(() => 1) };
  eq(settleEdges(beatBins(s, 120)).startS, 20, 'corrected beats delay the start');
  const sparse = { tSec: [1, 5, 9, 15], corrected: [0, 0, 0, 0], conf: [1, 1, 1, 1] };
  eq(beatBins(sparse, 20), [false, false], 'a bin under BEAT_MIN_PER_BIN beats is not clean');
  // O2Ring: nulls in the first 10 s, a null HR alone also counts
  const sp = Array.from({ length: 90 }, (_, i) => (i < 10 ? null : 97));
  const hr = Array.from({ length: 90 }, (_, i) => (i === 85 ? null : 60));
  eq(oxyBins(sp, hr), [false, true, true, true, true, true, true, true, true], 'one null second keeps a bin clean, ten do not');
  // common window: the later settled start and the earlier settled end bind
  const a = { sensor: 'ecg', t0Ms: 0, settledStartMs: 10_000, settledEndMs: 900_000 };
  const b = { sensor: 'oxy', t0Ms: 120_000, settledStartMs: 150_000, settledEndMs: 1_000_000 };
  const c = commonWindow([a, b]);
  eq([c.startMs, c.endMs, c.startBoundBy, c.endBoundBy, c.deviceStartSpreadS], [150_000, 900_000, 'oxy', 'ecg', 120], 'common window');
  eq(commonWindow([a]).reason, 'one-sensor', 'one sensor has no common window');
  eq(commonWindow([a, { ...b, settledStartMs: 950_000 }]).reason, 'no-overlap', 'disjoint sensors');
  // late wear is excluded from the settle distribution, and counted
  const night = (st, en) => ({ rows: [{ sensor: 'ecg', startS: st, endS: en, startLate: st > LATE_WEAR_S, endLate: en > LATE_WEAR_S, settledStartMs: 0 }], common: {} });
  const sm = summarize([night(10, 0), night(700, 0), night(20, 900)]);
  eq([sm.ecg.start.settle.n, sm.ecg.start.lateWear, sm.ecg.end.lateWear], [2, 1, 1], 'late wear excluded and counted');
  // the verdict: an empty corpus examined nothing; one leg past its floor fails and is named
  eq(verdictOf(summarize([]), ['x'], undefined).status, 'NOT_RUN', 'empty corpus');
  const many = Array.from({ length: MIN_NIGHTS }, (_, i) => night(i < 18 ? 0 : 400, 0));
  const v = verdictOf(summarize(many), ['x'], undefined);
  eq([v.status, /ecg start p90 400/.test(v.reason)], ['FAIL', true], 'a leg past its floor is named');
  eq(Verdict.validate(v).ok, true, 'the verdict validates');
  /* The limit is each leg's OWN floor plus one bin. The two nights sets differ by one bin. */
  const at = (key, st) => Array.from({ length: MIN_NIGHTS }, () => ({ rows: [{ sensor: key, startS: st, endS: 0, startLate: false, endLate: false }], common: {} }));
  for (const { key } of SENSORS) {
    const lim = limitOf(key, 'start');
    eq(/p90/.test(verdictOf(summarize(at(key, lim)), ['x'], undefined).reason || ''), false, `${key}: a p90 at the limit is inside the floor`);
    eq(new RegExp(`^${key} start p90 ${lim + BIN_S} `).test(verdictOf(summarize(at(key, lim + BIN_S)), ['x'], undefined).reason || ''), true, `${key}: one bin more is past the floor`);
  }
  /* A FLOORED LEG IS NEVER JUDGED, and the export says that it is floored. The planted export holds
     dirty beats for 100 s after the cut, so a tool that still judged it would read a FAIL. */
  const F0 = floorOf('ecg', 'start'),
    F1 = floorOf('ecg', 'end'),
    cut = Array.from({ length: 3000 - F0 - F1 }, (_, i) => F0 + i + 0.5);
  const es = { applied: true, reason: null, sensor: 'polar-h10', startFloorSec: F0, endFloorSec: F1 };
  const expOf = (edgeSettle, scrubDropped) => ({
    schema: { scrubDropped: scrubDropped || [] },
    recording: { startEpochMs: 0, durSec: 3000, ...(edgeSettle ? { edgeSettle } : {}) },
    timeseries: { rr: { tSec: cut, corrected: cut.map((x) => (x < F0 + 100 ? 1 : 0)), conf: cut.map(() => 1) } }
  });
  const nightsOf = (exp, n = MIN_NIGHTS) => Array.from({ length: n }, () => ({ rows: [sensorRow(SENSORS[0], exp)], common: {} }));
  const FL = summarize(nightsOf(expOf(es)));
  eq(
    [FL.ecg.start.settle.n, FL.ecg.start.floored, FL.ecg.start.delayAfterFloor.p90],
    [0, MIN_NIGHTS, 100],
    'a floored leg leaves the distribution, is counted, and its delay after the cut stays readable'
  );
  const vf = verdictOf(FL, ['x'], undefined);
  eq(
    [vf.status, /^floor-applied/.test(vf.reason), vf.population.checked, vf.population.excluded, Verdict.validate(vf).ok],
    ['NOT_APPLICABLE', true, 0, 2 * MIN_NIGHTS, true],
    'a floored corpus reads NOT_APPLICABLE, never PASS, and counts as excluded'
  );
  /* The same beats with NO floor stated keep the limit: the claim of the export decides, not its first beat. */
  eq(verdictOf(summarize(nightsOf(expOf(null))), ['x'], undefined).status, 'FAIL', 'the same late beats with no stated floor fail');
  eq(verdictOf(summarize(nightsOf(expOf({ ...es, applied: false, reason: 'recording-shorter-than-floors' }))), ['x'], undefined).status, 'FAIL', 'a floor that the node did not apply keeps the limit');
  /* A slow uncut sensor still reds when floored nights stand beside it. */
  const vm = verdictOf(summarize([...nightsOf(expOf(es)), ...nightsOf(expOf(null))]), ['x'], undefined);
  eq([vm.status, vm.result.legs[0].status, vm.result.excludedBy.floorApplied], ['FAIL', 'FAIL', 2 * MIN_NIGHTS], 'floored nights do not hide a slow uncut leg');
  const vl = verdictOf(summarize(nightsOf(expOf(null, ['recording.edgeSettle']))), ['x'], undefined);
  eq([vl.status, /floor-lost-in-scrub/.test(vl.reason), Verdict.validate(vl).ok], ['UNKNOWN', true, true], 'an export whose scrub deleted the floor is UNKNOWN, never a late sensor and never a pass');
  /* THE NUMBER FROM BEFORE THE CUT IS JUDGED, and the beats after the cut are not. The same cut beats
     stand in every leg here, so only the block the fold wrote can move the status. */
  const pre = (startS) => verdictOf(summarize(nightsOf(expOf({ ...es, measured: { startS, endS: 0, spanS: 3000, reason: startS == null ? 'never-clean' : null } }))), ['x'], undefined);
  eq(pre(limitOf('ecg', 'start')).result.legs[0].status, 'PASS', 'a settle time at the limit, measured before the cut, passes');
  const slow = pre(limitOf('ecg', 'start') + BIN_S);
  eq([slow.status, slow.result.legs[0].status, Verdict.validate(slow).ok], ['FAIL', 'FAIL', true], 'a floored leg whose settle time before the cut is past the limit fails');
  eq([pre(null).status === 'PASS', pre(null).population.checked], [false, 0], 'a leg that was never clean before the cut is not judged and is no pass');
  /* The fold's stamp decides the population (residue 2026-10-20-edge-settle-floors-pool-fold-
     rejected-nights). Real directories, because the claim IS that the file on disk is read. */
  const tmp = mkdtempSync(join(tmpdir(), 'edge-settle-'));
  try {
    const mk = (name, stamped) => {
      const d = join(tmp, name);
      mkdirSync(d);
      writeFileSync(join(d, `OxyDex_${name}.node-export.json`), '{}');
      if (stamped) writeFileSync(join(d, '.trio-stamp'), 'folded\n');
      return d;
    };
    eq(readNight(mk('2026-01-01', true), '2026-01-01').hasStamp, true, 'a folded night reports its stamp');
    eq(readNight(mk('2026-01-02', false), '2026-01-02').hasStamp, false, 'a night the fold rejected reports none');
    /* An unreadable export still yields a row, so the stamp is read for its own sake and never
       inferred from whether the night happened to parse. */
    eq(readNight(join(tmp, '2026-01-02'), '2026-01-02').rows.length, 1, 'the rejected night still has a row to exclude');
    /* The partition itself, over the two real directories just written. */
    const scan = ['2026-01-01', '2026-01-02'].map((d) => readNight(join(tmp, d), d));
    const kept = partition(scan, false);
    eq([kept.nights.map((n) => n.night), kept.unstamped.length, kept.excludedLegs], [['2026-01-01'], 1, 2], 'the default measures the folded night and counts the other');
    const all = partition(scan, true);
    eq([all.nights.length, all.excludedLegs], [2, 0], '--all-nights pools both and then excludes nothing');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  /* `checked + excluded = eligible` must still describe the WHOLE tree: a night left out of the
     measurement is counted, never dropped from the population. One excluded sensor row is two
     legs, a start and an end. */
  const vx = verdictOf(summarize([night(10, 0), night(20, 0)]), ['x'], undefined, 6);
  eq([vx.population.checked + vx.population.excluded === vx.population.eligible, vx.population.eligible], [true, 10], 'excluded legs stay inside eligible');
  eq(verdictOf(summarize([night(10, 0)]), ['x'], undefined).population.eligible, 2, 'the default excludes nothing, so an old caller is unchanged');
  eq(
    [exitCodeOf('PASS'), exitCodeOf('FAIL'), exitCodeOf('UNDERPOWERED'), exitCodeOf('NOT_RUN'), exitCodeOf('UNKNOWN'), exitCodeOf('NOT_APPLICABLE')],
    [0, 1, 1, 2, 1, 0],
    'a FAIL exits 1 and NOT_RUN exits 2, never 0'
  );
  const unreadNight = { rows: [{ sensor: 'ecg', t0Ms: null, reason: 'unreadable-export' }], common: {} };
  const vu = verdictOf(summarize([night(10, 0), unreadNight]), ['x'], undefined);
  eq([vu.result.excludedBy.noSeries > 0, /unreadable/.test(vu.reason || '')], [true, true], 'an unreadable export is counted in excludedBy and named in the reason');
  console.log(`selftest: all ${ran} selftests passed`);
}

function sampleNights() {
  // corpus-free: twenty synthetic three-sensor nights, settled inside the floors
  const exp = (t0Ms, durSec, dirtyS, key) =>
    key === 'oxy'
      ? {
          recording: { startEpochMs: t0Ms },
          timeseries: { spo2: { values: Array.from({ length: durSec }, (_, i) => (i < dirtyS ? null : 97)) }, hr: { values: Array.from({ length: durSec }, () => 60) } }
        }
      : (() => {
          const tSec = Array.from({ length: durSec }, (_, i) => i + 0.5);
          return { recording: { startEpochMs: t0Ms, durSec }, timeseries: { [key === 'ecg' ? 'rr' : 'ppi']: { tSec, corrected: tSec.map((t) => (t < dirtyS ? 1 : 0)), conf: tSec.map(() => 1) } } };
        })();
  return Array.from({ length: MIN_NIGHTS }, (_, i) => {
    const t0 = Date.UTC(2026, 5, 1 + i, 22, 0, 0);
    const rows = SENSORS.map((s, k) => sensorRow(s, exp(t0 + k * 30_000, 1800, 10 * (i % 4), s.key)));
    return { night: `sample-${i}`, rows, common: commonWindow(rows) };
  });
}

function main(argv) {
  if (argv.includes('--selftest')) return selftest();
  if (argv.includes('--verdict-sample')) {
    const sample = summarize(sampleNights());
    sample.nights = { offered: MIN_NIGHTS, rowless: 0, scanned: MIN_NIGHTS, folded: MIN_NIGHTS, unstamped: 0, measured: MIN_NIGHTS, pooled: false };
    console.log(JSON.stringify(verdictOf(sample, ['tools/edge-settle.mjs --verdict-sample (synthetic nights)'], undefined, 0), null, 2));
    return 0;
  }
  const at = argv.indexOf('--root');
  const root = at >= 0 ? resolve(argv[at + 1]) : trioFoldDir(ROOT, { flag: '--root', fallback: trackedUploadPath(ROOT, 'uploads/trio') });
  /* THE DENOMINATOR IS THE OFFER, NOT THE SURVIVORS. `scanned` below keeps only nights that gave at
     least one row, and every figure under it was divided by `scanned.length` — so a night directory
     the walk offered and the read could not score left the population entirely, and the tool could
     report 12 of 12 nights measured over a tree holding 40. The snapshot states what the walk
     offered; `notANight` names the offered nights no row came back from (§∅ — a reduced coverage is
     annotated, never silently renormalised). */
  const POP = { re: /^\d{4}-\d\d-\d\d$/ };
  const popBefore = snapshotNights(root, POP);
  if (!popBefore.ok) {
    console.error(`edge-settle: ${popBefore.reason} — ${root}; pass --root <dir>`);
    process.exit(2);
  }
  const pooled = argv.includes('--all-nights');
  const scanned = [];
  for (const night of popBefore.nights) {
    const n = readNight(join(root, night), night);
    if (n.rows.length) scanned.push(n);
  }
  const rowless = notANight(popBefore, scanned);
  /* THE DIFFERENCE ANSWERS TO THE ARITHMETIC (#4506). The summary below publishes `scanned`, so
     that count is what the identity is handed: a night read twice would push the published figure
     past the distinct count, and this is where it would say so. */
  coverageIdentity(popBefore, scanned, rowless, { printedScored: scanned.length });
  const { nights, unstamped, excludedLegs } = partition(scanned, pooled);
  if (!nights.length && unstamped.length) {
    console.error(`edge-settle: ${unstamped.length} night(s) under ${root} and not one carries a .trio-stamp, so the fold completed on none of them.`);
    console.error('Pass --all-nights to measure them anyway; the result then pools nights the fold rejects and is not the floor population.');
    process.exit(2);
  }
  const population = populationVerdict(popBefore, snapshotNights(root, POP), {
    tool: 'tools/edge-settle.mjs',
    evidence: ['tools/edge-settle.mjs']
  });
  const summary = summarize(nights);
  summary.nights = {
    offered: popBefore.n,
    rowless: rowless.length,
    scanned: scanned.length,
    folded: scanned.length - unstamped.length,
    unstamped: unstamped.length,
    measured: nights.length,
    pooled
  };
  const verdict = verdictOf(summary, nights.length ? [root] : [], undefined, excludedLegs);
  if (argv.includes('--json')) {
    console.log(
      JSON.stringify(
        { constants: { BIN_S, CLEAN_RUN_S, BEAT_MIN_PER_BIN, BEAT_CLEAN_SHARE, CONF_MIN, OXY_MIN_PER_BIN, LATE_WEAR_S, FLOORS, MIN_NIGHTS }, nights, summary, verdict, population },
        null,
        2
      )
    );
    return exitCodeOf(verdict.status);
  }
  const fmt = (v) => (v == null ? '—' : String(v));
  if (argv.includes('--nights')) {
    for (const n of nights) {
      const cells = n.rows.map((r) => `${r.sensor} ${r.reason || `${r.startS}/${r.endS}`}`);
      const c = n.common;
      console.log(`${n.night}  ${cells.join('  ')}  common ${c.reason || `${Math.round(c.spanS / 60)} min, start←${c.startBoundBy}, end←${c.endBoundBy}`}`);
    }
  }
  console.log(`edge-settle over ${nights.length} nights in ${root}`);
  console.log(
    pooled
      ? `POOLED by --all-nights: ${summary.nights.folded} folded + ${summary.nights.unstamped} with no .trio-stamp. The fold rejected those, so this is NOT the floor population.`
      : `population: ${summary.nights.folded} folded (.trio-stamp present) · ${summary.nights.unstamped} excluded, the fold never folded them (--all-nights to pool them)`
  );
  console.log(
    `offered: ${popBefore.n} night directory(ies) under ${root}` +
      `; ${scanned.length} gave at least one row` +
      (rowless.length ? `; ${rowless.length} gave none: ${rowless.join(', ')}` : '; none gave none')
  );
  const rl = ruleLine(population);
  if (rl) console.log(rl);
  console.log(`POPULATION ${JSON.stringify(population)}`);
  console.log(`settle seconds (late wear > ${LATE_WEAR_S} s excluded and counted; never-clean is null, not 0)`);
  console.log('sensor edge    n   p50   p90   p95   max   late  never  unread');
  for (const { key } of SENSORS)
    for (const edge of ['start', 'end']) {
      const l = summary[key][edge];
      const d = l.settle;
      console.log(
        `${key.padEnd(6)} ${edge.padEnd(5)} ${String(d.n).padStart(4)} ${[d.p50, d.p90, d.p95, d.max].map((v) => fmt(v).padStart(5)).join(' ')} ${String(l.lateWear).padStart(6)} ${String(l.neverClean).padStart(6)} ${String(l.noSeries).padStart(7)}`
      );
    }
  const c = summary.common;
  const sp = c.deviceStartSpreadS;
  if (SENSORS.some(({ key }) => ['start', 'end'].some((edge) => summary[key][edge].delayAfterFloor.n))) {
    console.log('seconds from the cut to the first clean minute after it (reported, never judged):');
    for (const { key } of SENSORS)
      for (const edge of ['start', 'end']) {
        const l = summary[key][edge];
        const d = l.delayAfterFloor;
        if (!d.n) continue;
        console.log(
          `${key.padEnd(6)} ${edge.padEnd(5)} measured before the cut ${String(l.measuredBeforeCut).padStart(4)} · not measured ${String(l.floored).padStart(4)} · n ${d.n} · p50 ${fmt(d.p50)} · p90 ${fmt(d.p90)} · p95 ${fmt(d.p95)} · max ${fmt(d.max)}`
        );
      }
  }
  console.log(`common window: ${c.withWindow} of ${c.nights} multi-sensor nights (${c.noOverlap} with no overlap)`);
  console.log(`device start spread s: p50 ${fmt(sp.p50)} · p90 ${fmt(sp.p90)} · max ${fmt(sp.max)}`);
  console.log(`start bound by ${JSON.stringify(c.startBoundBy)} · end bound by ${JSON.stringify(c.endBoundBy)}`);
  console.log(`status ${verdict.status}${verdict.reason ? ' — ' + verdict.reason : ''}`);
  return exitCodeOf(verdict.status);
}

if (isCliEntry(import.meta.url)) process.exit(main(process.argv.slice(2)) ?? 0);
