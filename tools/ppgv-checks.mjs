#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Michal Planicka
/* ppgv-checks.mjs — the two pre-stated checks of
   briefs/PPGDEX-PULSE-AMPLITUDE-VARIABILITY-2026-11-28-BRIEF.md §5.

   CHECK A — cross-site agreement. Unit: a 120 s window in which a Verity record and an O2Ring record
   both hold accepted beats over the same wall-clock span. Criterion, pre-stated in the brief:
   Spearman rho between the amplitude LF% on the two sites, rho >= 0.4 counts as tracking.
   UNDERPOWERED under 30 windows. A rho under 0.4 is a finding, and the verdict says so.

   CHECK B — independence from HRV. Unit: a 120 s window on a Verity record that holds a PPGV value
   and an interval LF share. Criterion, pre-stated in the brief: |Spearman rho| < 0.3. The same
   30-window floor applies; it was stated here on 2026-12-05, before the first run.

   The interval LF share of a window is LF / totalPower of `PPGDSP.lombScargle` over the kept NN
   beats inside that window: the node publishes no 120 s interval spectrum of its own.

   AGGREGATES ONLY. The output holds counts and two correlation coefficients. No per-night and no
   per-window value leaves this process.

   One stream is parsed, analysed and released before the next, so the resident set stays at one
   night of one device.

     node tools/ppgv-checks.mjs                      # both checks over the capture tree
     node tools/ppgv-checks.mjs --tree <dir>         # another tree of <date>/<stream> folders
     node tools/ppgv-checks.mjs --out <file.json>    # write both verdicts
     node tools/ppgv-checks.mjs --verdict-sample     # Check A as NOT_RUN, alone on stdout
     node tools/ppgv-checks.mjs --verdict-sample --check B
     node tools/ppgv-checks.mjs --selftest */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { exitForAll } from './verdict-exit.mjs';
import { spawnSync } from 'node:child_process';
import { populationVerdict, producedByOf, snapshotEntries } from './corpus-scope-core.mjs';
import { realms } from './cvhr-gap-edge.mjs';
import { writeRootOrDie } from './write-root.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));
const TOOL = 'tools/ppgv-checks.mjs';
const BRIEF = 'briefs/PPGDEX-PULSE-AMPLITUDE-VARIABILITY-2026-11-28-BRIEF.md';
const DEFAULT_TREE = '/srv/data/tepna-corpus/uploads/captures';
const VERITY_RE = /^Polar_VeritySense_.*_PPG\.txt$/;
const RING_RE = /^Wellue_O2Ring-S_.*_PPG\.txt$/;
/* PRE-STATED — the brief's §5, never tuned on the data they judge. */
export const RHO_TRACKS = 0.4;
export const RHO_INDEPENDENT = 0.3;
export const MIN_WINDOWS = 30;
/* Two windows describe the same span when their starts sit within half a shift of each other. */
export const PAIR_TOL_MS = 30000;
const WIN_SEC = 120;

/* The shared reader resolves the commit from the git directory, so this tool spawns no child. */
const PRODUCED_BY = producedByOf(TOOL, null);
const CRIT_A = { name: 'spearman_rho_amplitude_lfpct_verity_vs_o2ring', threshold: RHO_TRACKS, unit: 'rho', direction: 'gte' };
/* The brief states a STRICT bound, |rho| < 0.3. The contract's directions hold no strict form, so the
   field reads `lte`, the name says `strictly_under`, and the status below applies the strict test. */
const CRIT_B = { name: 'abs_spearman_rho_amplitude_lfpct_vs_interval_lfpct_strictly_under', threshold: RHO_INDEPENDENT, unit: 'rho', direction: 'lte' };

/* Average ranks, so a tie does not invent an order. */
export function ranks(v) {
  const idx = v.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]);
  const out = new Array(v.length);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[idx[k][1]] = r;
    i = j + 1;
  }
  return out;
}
/* `null` when the coefficient does not exist: under 3 pairs, or one side that never moves. */
export function spearman(x, y) {
  const n = x.length;
  if (n !== y.length || n < 3) return null;
  const rx = ranks(x),
    ry = ranks(y);
  let mx = 0,
    my = 0;
  for (let i = 0; i < n; i++) {
    mx += rx[i];
    my += ry[i];
  }
  mx /= n;
  my /= n;
  let sxy = 0,
    sxx = 0,
    syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (rx[i] - mx) * (ry[i] - my);
    sxx += (rx[i] - mx) * (rx[i] - mx);
    syy += (ry[i] - my) * (ry[i] - my);
  }
  if (!(sxx > 0) || !(syy > 0)) return null;
  return sxy / Math.sqrt(sxx * syy);
}

/* One stream → its windows on the wall clock, each with the amplitude LF% (or its refusal) and the
   interval LF share of the same span. Returns `{ reason }` when the stream carries nothing to read. */
export function scoreStream(P, path) {
  const runs = path.replace(/\.txt$/, 'RUNS.txt');
  const runsText = existsSync(runs) ? readFileSync(runs, 'utf8') : null;
  const rec = P.parsePPG(readFileSync(path, 'utf8'), runsText ? { runsText } : undefined);
  if (!rec || !rec.relSec || !(rec.n > 0)) return { reason: 'parsePPG returned no samples' };
  if (rec.t0Ms == null || !isFinite(rec.t0Ms)) return { reason: 'the stream carries no start stamp' };
  const r = P.analyze(rec, null);
  const pav = r && r.pav;
  if (!pav || !pav.windows) return { reason: pav && pav.reason ? pav.reason : 'analyze returned no PPGV result' };
  const base = rec.relSec[0];
  const tt = r.tt || [],
    nn = r.nn || [];
  let i0 = 0;
  const windows = pav.windows.map((w) => {
    const a = base + w.tSec,
      b = a + WIN_SEC;
    let hrvLfPct = null;
    if (w.reason == null) {
      while (i0 < tt.length && tt[i0] < a) i0++;
      let i1 = i0;
      while (i1 < tt.length && tt[i1] < b) i1++;
      const f = i1 - i0 >= 8 ? P.lombScargle(tt.slice(i0, i1), nn.slice(i0, i1)) : null;
      if (f && f.lf != null && f.totalPower != null && f.totalPower > 0) hrvLfPct = (100 * f.lf) / f.totalPower;
    }
    return { startMs: rec.t0Ms + a * 1000, n: w.n, lfPct: w.lfPct, reason: w.reason, hrvLfPct };
  });
  return { windows };
}

/* Pair each Verity window with the nearest unused ring window inside the tolerance. Both lists are
   in time order, so one forward pass is enough. */
export function pairWindows(verity, ring, tolMs = PAIR_TOL_MS) {
  const pairs = [];
  let j = 0;
  for (const v of verity) {
    while (j < ring.length && ring[j].startMs < v.startMs - tolMs) j++;
    let best = -1;
    for (let k = j; k < ring.length && ring[k].startMs <= v.startMs + tolMs; k++) if (best < 0 || Math.abs(ring[k].startMs - v.startMs) < Math.abs(ring[best].startMs - v.startMs)) best = k;
    if (best >= 0) {
      pairs.push([v, ring[best]]);
      j = best + 1;
    }
  }
  return pairs;
}

function at() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}
function finish(v) {
  const bad = Verdict.validate(v);
  if (bad && bad.ok === false) throw new Error('ppgv-checks: invalid verdict — ' + JSON.stringify(bad));
  return v;
}
function notRun(which, reason) {
  return finish(
    Verdict.make({
      gate: which === 'B' ? 'ppgv-check-b-independence-from-hrv' : 'ppgv-check-a-cross-site',
      status: 'NOT_RUN',
      population: { checked: 0, eligible: 0, excluded: 0 },
      criterion: which === 'B' ? CRIT_B : CRIT_A,
      result: null,
      evidence: [TOOL, BRIEF],
      reason,
      producedBy: PRODUCED_BY,
      at: at()
    })
  );
}

export function verdictA(eligible, x, y, extra) {
  /* NOTHING EXAMINED IS NOT_RUN. UNDERPOWERED means examined and under the floor (Shrike 616 F2). */
  if (!eligible) return notRun('A', 'no window held a measured stream on both sites, so nothing was examined');
  const checked = x.length;
  const rho = spearman(x, y);
  let status, reason;
  if (checked < MIN_WINDOWS) {
    status = 'UNDERPOWERED';
    reason = `${checked} window(s) hold a value on both sites, under the pre-stated floor of ${MIN_WINDOWS}`;
  } else if (rho == null) {
    status = 'UNKNOWN';
    reason = 'the coefficient does not exist: one site reads the same LF share in every window';
  } else if (rho >= RHO_TRACKS) {
    status = 'PASS';
    reason = null;
  } else {
    status = 'FAIL';
    reason = `rho ${rho.toFixed(3)} is under ${RHO_TRACKS}. The brief pre-states this as a finding, not a failure of the build: two sites, two optical geometries, one of which gain-normalises on the device`;
  }
  return finish(
    Verdict.make({
      gate: 'ppgv-check-a-cross-site',
      status,
      population: { checked, eligible, excluded: eligible - checked },
      criterion: CRIT_A,
      result: { rho: rho == null ? null : Number(rho.toFixed(3)), unit: '120 s window on both sites', ...extra },
      evidence: [TOOL, BRIEF],
      reason,
      producedBy: PRODUCED_BY,
      at: at()
    })
  );
}
export function verdictB(eligible, x, y, extra) {
  if (!eligible) return notRun('B', 'no Verity window held a measured stream, so nothing was examined');
  const checked = x.length;
  const rho = spearman(x, y);
  let status, reason;
  if (checked < MIN_WINDOWS) {
    status = 'UNDERPOWERED';
    reason = `${checked} window(s) hold both values, under the pre-stated floor of ${MIN_WINDOWS}`;
  } else if (rho == null) {
    status = 'UNKNOWN';
    reason = 'the coefficient does not exist: one series reads the same value in every window';
  } else if (Math.abs(rho) < RHO_INDEPENDENT) {
    status = 'PASS';
    reason = null;
  } else {
    status = 'FAIL';
    reason = `|rho| ${Math.abs(rho).toFixed(3)} is not under ${RHO_INDEPENDENT}: the amplitude LF share moves with the interval LF share on these windows`;
  }
  return finish(
    Verdict.make({
      gate: 'ppgv-check-b-independence-from-hrv',
      status,
      population: { checked, eligible, excluded: eligible - checked },
      criterion: CRIT_B,
      result: { rho: rho == null ? null : Number(rho.toFixed(3)), unit: '120 s window on a Verity record', ...extra },
      evidence: [TOOL, BRIEF],
      reason,
      producedBy: PRODUCED_BY,
      at: at()
    })
  );
}

/* An UNREADABLE directory is named, never read as an empty one (Shrike 616 F1). `unreadable` is a Map
   of dir → reason, so the two snapshots and the loop name each directory once. */
function streamsOf(dir, re, unreadable) {
  let kids = [];
  try {
    kids = readdirSync(dir);
  } catch (e) {
    if (unreadable) unreadable.set(dir, (e && e.code) || String(e));
    return [];
  }
  return kids
    .filter((f) => re.test(f))
    .sort()
    .map((f) => join(dir, f));
}

function dateDirsOf(tree, unreadable) {
  return readdirSync(tree)
    .filter((d) => {
      try {
        return statSync(join(tree, d)).isDirectory();
      } catch (e) {
        if (unreadable) unreadable.set(join(tree, d), (e && e.code) || String(e));
        return false;
      }
    })
    .sort();
}

/* THE POPULATION RULE: each PPG stream of the two sites, one level under a capture date. The run
   snapshots it before and after, so a stream that arrives or leaves during the run is visible. */
export function listPpgvStreams(tree, unreadable) {
  const out = [];
  for (const d of dateDirsOf(tree, unreadable)) for (const re of [VERITY_RE, RING_RE]) for (const p of streamsOf(join(tree, d), re, unreadable)) out.push(p);
  return out;
}

/* A population over an offer that skipped an unreadable directory cannot read PASS: the run did not
   enumerate the corpus it reports on. The status becomes UNKNOWN, and the reason names each one. */
export function truncatedPopulation(population, unreadable) {
  if (!unreadable.size || population.status !== 'PASS') return population;
  const names = [...unreadable].map(([d, why]) => `${d} (${why})`);
  return Verdict.make({ ...population, status: 'UNKNOWN', reason: `${unreadable.size} directory(ies) could not be read, so the offer is truncated: ${names.join(', ')}` });
}

export async function run({ tree = DEFAULT_TREE, say = () => {} } = {}) {
  if (!existsSync(tree)) return { A: notRun('A', `no capture tree at ${tree} (docs/CORPUS-LOCATIONS.md; a worktree has no corpus)`), B: notRun('B', `no capture tree at ${tree}`), population: null };
  const unreadable = new Map();
  const list = (t) => listPpgvStreams(t, unreadable);
  const popBefore = snapshotEntries(tree, { list, unit: 'records' });
  const { P } = await realms();
  const dates = dateDirsOf(tree, unreadable);
  const ax = [],
    ay = [],
    bx = [],
    by = [];
  let eligA = 0,
    eligB = 0,
    datesBoth = 0,
    datesVerity = 0,
    streamsRead = 0,
    streamsRefused = 0;
  for (const d of dates) {
    const vs = streamsOf(join(tree, d), VERITY_RE, unreadable),
      rs = streamsOf(join(tree, d), RING_RE, unreadable);
    if (!vs.length) continue;
    datesVerity++;
    if (rs.length) datesBoth++;
    const vWin = [],
      rWin = [];
    for (const [list, sink] of [
      [vs, vWin],
      [rs, rWin]
    ])
      for (const p of list) {
        let s;
        try {
          s = scoreStream(P, p);
        } catch (e) {
          s = { reason: 'the stream threw: ' + (e && e.message ? e.message : String(e)) };
        }
        if (s.windows) {
          streamsRead++;
          for (const w of s.windows) sink.push(w);
        } else streamsRefused++;
      }
    vWin.sort((a, b) => a.startMs - b.startMs);
    rWin.sort((a, b) => a.startMs - b.startMs);
    for (const w of vWin) {
      if (!(w.n > 0)) continue;
      eligB++;
      if (w.lfPct != null && w.hrvLfPct != null) {
        bx.push(w.lfPct);
        by.push(w.hrvLfPct);
      }
    }
    for (const [v, r] of pairWindows(vWin, rWin)) {
      if (!(v.n > 0) || !(r.n > 0)) continue;
      eligA++;
      if (v.lfPct != null && r.lfPct != null) {
        ax.push(v.lfPct);
        ay.push(r.lfPct);
      }
    }
    say(`  date ${datesVerity}: ${vs.length} Verity stream(s), ${rs.length} ring stream(s)`);
  }
  const extra = { captureDatesWithVerity: datesVerity, captureDatesWithBothSites: datesBoth, streamsRead, streamsRefused, unreadableDirs: unreadable.size };
  const population = truncatedPopulation(populationVerdict(popBefore, snapshotEntries(tree, { list, unit: 'records' }), { tool: TOOL, evidence: [TOOL] }), unreadable);
  return { A: verdictA(eligA, ax, ay, extra), B: verdictB(eligB, bx, by, extra), population, unreadable: [...unreadable].map(([dir, reason]) => ({ dir, reason })) };
}

/* ── selftest: the statistics and the pairing, on values whose answer is known ───────────────── */
export function selftest() {
  let n = 0,
    bad = 0;
  const ok = (name, cond) => {
    n++;
    if (!cond) {
      bad++;
      console.error('  ✗ ' + name);
    }
  };
  ok('a monotone pair has rho 1', Math.abs(spearman([1, 2, 3, 4], [10, 20, 25, 90]) - 1) < 1e-12);
  ok('a reversed pair has rho -1', Math.abs(spearman([1, 2, 3, 4], [9, 7, 5, 1]) + 1) < 1e-12);
  ok('a flat side has no coefficient', spearman([1, 2, 3], [5, 5, 5]) === null);
  ok('two pairs have no coefficient', spearman([1, 2], [2, 1]) === null);
  ok('ties take the average rank', ranks([3, 1, 3]).join() === '2.5,1,2.5');
  const V = [{ startMs: 0 }, { startMs: 60000 }, { startMs: 120000 }],
    R = [{ startMs: 20000 }, { startMs: 135000 }, { startMs: 400000 }];
  const pr = pairWindows(V, R);
  ok('a window pairs inside the tolerance and a ring window serves once', pr.length === 2 && pr[0][1].startMs === 20000 && pr[1][0].startMs === 120000);
  const under = verdictA(40, [1, 2, 3], [1, 2, 3], {});
  ok('under the floor the verdict is UNDERPOWERED with its counts', under.status === 'UNDERPOWERED' && under.population.checked === 3 && under.population.excluded === 37);
  const xs = Array.from({ length: 40 }, (_, i) => i),
    ys = xs.map((v) => v * 2 + 1);
  ok('a tracking pair passes Check A', verdictA(40, xs, ys, {}).status === 'PASS');
  ok('the same pair fails Check B, which asks for independence', verdictB(40, xs, ys, {}).status === 'FAIL');
  const zig = xs.map((v) => (v * 7919) % 41);
  ok('an unrelated pair passes Check B', Math.abs(spearman(xs, zig)) < RHO_INDEPENDENT && verdictB(40, xs, zig, {}).status === 'PASS');
  ok('the sample verdict is NOT_RUN and valid', notRun('A', 'sample').status === 'NOT_RUN' && notRun('B', 'sample').gate === 'ppgv-check-b-independence-from-hrv');
  /* NOTHING EXAMINED IS NOT_RUN, AND A SHORT SET STAYS UNDERPOWERED (Shrike 616 F2). */
  ok('Check A over no eligible window is NOT_RUN', verdictA(0, [], [], {}).status === 'NOT_RUN');
  ok('Check B over no eligible window is NOT_RUN', verdictB(0, [], [], {}).status === 'NOT_RUN');
  ok('Check A over 3 eligible windows under the floor stays UNDERPOWERED', verdictA(3, [1, 2], [1, 2], {}).status === 'UNDERPOWERED');
  ok('Check B over 3 eligible windows under the floor stays UNDERPOWERED', verdictB(3, [1, 2], [1, 2], {}).status === 'UNDERPOWERED');
  /* AN UNREADABLE DIRECTORY IS NAMED, AND THE POPULATION CANNOT READ PASS OVER IT (Shrike 616 F1). */
  const gone = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--tree', join(tmpdir(), 'ppgv-no-such-tree')], { encoding: 'utf8' });
  ok('a run over an absent capture tree exits 2', gone.status === 2);
  const tree = mkdtempSync(join(tmpdir(), 'ppgv-st-'));
  try {
    for (const d of ['2026-07-01', '2026-07-02']) mkdirSync(join(tree, d));
    writeFileSync(join(tree, '2026-07-01', 'Polar_VeritySense_0C301E3F_20260701_010000_PPG.txt'), 'x\n');
    writeFileSync(join(tree, '2026-07-02', 'Polar_VeritySense_0C301E3F_20260702_010000_PPG.txt'), 'x\n');
    chmodSync(join(tree, '2026-07-02'), 0o000);
    const lost = new Map();
    const got = listPpgvStreams(tree, lost);
    const denied = (() => {
      try {
        readdirSync(join(tree, '2026-07-02'));
        return false;
      } catch {
        return true;
      }
    })();
    /* A root account reads a mode-000 directory, so the legs bind only where the mode denies. */
    if (denied) {
      ok('a mode-000 date directory is named unreadable', lost.size === 1 && [...lost.keys()][0].endsWith('2026-07-02'));
      ok('and the readable one still lists its stream', got.length === 1);
      const snap = snapshotEntries(tree, { list: (t) => listPpgvStreams(t, lost), unit: 'records' });
      const pop = truncatedPopulation(populationVerdict(snap, snap, { tool: TOOL, evidence: [TOOL] }), lost);
      ok('the population over that truncated offer reads UNKNOWN, never PASS', pop.status === 'UNKNOWN' && /2026-07-02/.test(pop.reason) && Verdict.validate(pop).ok);
    }
    /* An entry whose stat fails (a dangling link) is named too, never read as an absent night. */
    symlinkSync(join(tree, 'no-such-target'), join(tree, '2026-07-03'));
    const lost2 = new Map();
    listPpgvStreams(tree, lost2);
    const dangling = [...lost2.keys()].find((k) => k.endsWith('2026-07-03'));
    ok('a capture-date entry that cannot be stat-ed is named unreadable', dangling != null && lost2.get(dangling) === 'ENOENT');
    const none = new Map();
    const snap2 = snapshotEntries(tree, { list: () => ['a'], unit: 'records' });
    const pass = populationVerdict(snap2, snap2, { tool: TOOL, evidence: [TOOL] });
    ok('CONTROL · a population with no unreadable directory keeps its PASS', truncatedPopulation(pass, none) === pass && pass.status === 'PASS');
  } finally {
    chmodSync(join(tree, '2026-07-02'), 0o755);
    rmSync(tree, { recursive: true, force: true });
  }
  console.log(`${bad ? '✗' : '✓'} ppgv-checks selftest: ${n - bad}/${n} assertions passed`);
  return bad ? 1 : 0;
}

const ARGV_SPEC = { valued: ['--tree', '--out', '--check'], boolean: ['--verdict-sample', '--selftest'] };
const isMain = isCliEntry(import.meta.url);
if (isMain) {
  refuseUnknownArgvOrExit(process.argv.slice(2), ARGV_SPEC, { tool: 'ppgv-checks' });
  const argv = process.argv.slice(2);
  const val = (k) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : null);
  if (argv.includes('--selftest')) process.exit(selftest());
  if (argv.includes('--verdict-sample')) {
    console.log(JSON.stringify(notRun(val('--check') === 'B' ? 'B' : 'A', 'no stream was examined (--verdict-sample)'), null, 1));
    process.exit(0);
  }
  const res = await run({ tree: val('--tree') || DEFAULT_TREE, say: (s) => console.error(s) });
  const out = val('--out');
  /* A relative `--out` is a work-unit artifact, so it resolves against the checkout the run stands
     in, and a run from another checkout refuses by name. An absolute path is the caller's own. */
  if (out)
    writeFileSync(
      isAbsolute(out) ? out : join(writeRootOrDie(import.meta.url), out),
      JSON.stringify({ checkA: res.A, checkB: res.B, population: res.population, unreadable: res.unreadable || [] }, null, 1) + '\n'
    );
  if (res.population) console.error(`corpus population: ${res.population.status} — ${res.population.population.checked} stream(s) of ${res.population.population.eligible} under the capture tree`);
  for (const u of res.unreadable || []) console.error(`  unreadable directory: ${u.dir} (${u.reason})`);
  console.log(JSON.stringify(res.A, null, 1));
  console.log(JSON.stringify(res.B, null, 1));
  console.error(`▸ Check A: ${res.A.status} · Check B: ${res.B.status}`);
  process.exit(exitForAll([res.A, res.B, ...(res.population ? [res.population] : [])], { couldNotLook: true }));
}
