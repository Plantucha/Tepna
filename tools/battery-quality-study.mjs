// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
/**
 * battery-quality-study — does a device's battery percent change the data the box collects?
 * Runs the design frozen in `briefs/BATTERY-VS-SIGNAL-QUALITY-2026-11-29-BRIEF.md` §5–§6.
 *
 * WHY. The owner asked whether battery level changes the collected data (board #10121). Two months
 * of LINK and OXYFRAME sidecars already carry a percent for four devices, so the percent half is
 * answerable now. Voltage is not: only the Muse decodes a `cell_mv`, and nothing writes it yet.
 *
 * THE ONE THING THIS TOOL MUST NOT DO is read a within-night battery slope. The battery falls with
 * time, so that slope IS the time-of-night slope and no sample size separates them. Every contrast
 * here is BETWEEN nights inside one clock hour (§5).
 *
 * A battery percent on a `connected=0` LINK row is a re-stamped `STATUS` cache, not a reading
 * (§3: 105,621 such rows, 21 value changes). The reader drops them and counts what it dropped.
 *
 *   node tools/battery-quality-study.mjs --captures <dir>     run, print the report
 *   node tools/battery-quality-study.mjs --captures <dir> --json   print the tepna.verdict/1 object
 *   node tools/battery-quality-study.mjs --selftest           the pure legs, no corpus
 */
import vm from 'node:vm';
import { readFileSync, readdirSync } from 'node:fs';
import { join, basename } from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { populationVerdict, snapshotNights } from './corpus-scope-core.mjs';

const require_ = createRequire(import.meta.url);
const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const Verdict = require_(join(ROOT, 'verdict.js'));
const TOOL = 'tools/battery-quality-study.mjs';

/* The refusal fires for the CLI ONLY: `process.argv` belongs to whoever runs, and a module-scope
   read would refuse the IMPORTER's flags — the suite's own `--jobs=auto` among them. */
const IS_CLI = isCliEntry(import.meta.url);
const ARGV_SPEC = { boolean: ['--selftest', '--json', '--verdict-sample', '--help', '-h'], valued: ['--captures'] };
if (IS_CLI) refuseUnknownArgvOrExit(process.argv.slice(2), ARGV_SPEC, { tool: 'battery-quality-study' });

/* ── the frozen constants of §5–§6. Changing one invalidates the pre-state. ───────────────── */
export const MIN_NIGHTS_PER_STRATUM = 5;
export const MIN_STRATA = 3;
export const RHO_PRESENT = 0.3;
export const SIGN_AGREE_SHARE = 2 / 3;
export const MIN_BATTERY_SPREAD_PP = 15;
/* The LINK poll cadence (`capture.py` link logger, ~25 s). Only a denominator: drops per connected
   hour needs the connected SPAN, and a row count times the cadence is the span the file can prove. */
export const LINK_CADENCE_S = 25;

/* ── ONE PARSER. `clock.js` `DexClock.parseTimestamp`, in a vm realm, never `new Date(str)`
      (Clock Contract §2). The host stamp is ISO with no zone, so components are read verbatim and
      `offsetMin` is null — a floating wall-clock ms, which is what an hour-of-night bin needs. ── */
export function loadClock() {
  const DexBuild = require_(join(ROOT, 'tools/build-core.js'));
  const noop = () => {};
  const s = {
    console,
    Math,
    Date,
    JSON,
    isNaN,
    isFinite,
    parseFloat,
    parseInt,
    Number,
    String,
    Object,
    Array,
    RegExp,
    Error,
    TypeError,
    Map,
    Set,
    TextDecoder,
    Uint8Array,
    Int32Array,
    Float32Array,
    Float64Array,
    performance,
    setTimeout,
    clearTimeout,
    addEventListener: noop,
    removeEventListener: noop
  };
  s.window = s;
  s.self = s;
  s.globalThis = s;
  s.document = {
    createElement: () => ({ style: {}, getContext: () => null, appendChild: noop }),
    addEventListener: noop,
    querySelector: () => null,
    querySelectorAll: () => [],
    body: { appendChild: noop }
  };
  const ctx = vm.createContext(s);
  vm.runInContext(DexBuild.classicify(readFileSync(join(ROOT, 'clock.js'), 'utf8')), ctx, {
    filename: join(ROOT, 'clock.js')
  });
  const parse = vm.runInContext('DexClock.parseTimestamp', ctx);
  return (raw) => {
    const r = parse(raw);
    return r && Number.isFinite(r.tMs) ? r.tMs : null;
  };
}

/* ── statistics. Spearman = Pearson on mid-ranks; ties share their mean rank. ─────────────── */
export function ranks(xs) {
  const idx = xs.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
  const out = new Array(xs.length);
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j += 1;
    const mid = (i + j) / 2 + 1;
    for (let k = i; k <= j; k += 1) out[idx[k][1]] = mid;
    i = j + 1;
  }
  return out;
}

export function pearson(xs, ys) {
  const n = xs.length;
  if (n < 3) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0,
    sxx = 0,
    syy = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = xs[i] - mx,
      dy = ys[i] - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  /* A constant column has no rank order, so the correlation is undefined — null, never 0 (§∅). */
  if (sxx === 0 || syy === 0) return null;
  return sxy / Math.sqrt(sxx * syy);
}

export const spearman = (xs, ys) => pearson(ranks(xs), ranks(ys));

export function median(xs) {
  if (!xs.length) return null;
  const a = xs.slice().sort((p, q) => p - q);
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

/* ── readers. Both skip `#` comment lines and the header row. ─────────────────────────────── */
const num = (v) => (v === '' || v === undefined ? null : Number.isFinite(+v) ? +v : null);

/** LINK: `Phone timestamp;device;connected;rssi_dbm;battery_pct;frames_dropped;frames_duplicated;link_epoch;address` */
export function parseLink(text, tMsOf) {
  const rows = [];
  const seen = new Map(); // every device the file names, INCLUDING one that never connected
  let dropped = 0;
  let header = false;
  for (const line of text.split('\n')) {
    if (!line || line[0] === '#') continue;
    if (!header) {
      header = true;
      continue;
    }
    const c = line.split(';');
    if (c.length < 9) continue;
    const tMs = tMsOf(c[0]);
    if (tMs === null) continue; /* a stamp-less row is never dated by a neighbour (Clock Contract §2.6) */
    const seenKey = (c[8] || '').trim() || c[1];
    if (!seen.has(seenKey)) seen.set(seenKey, c[1]);
    const connected = c[2].trim() === '1';
    const batt = num(c[4]);
    /* §3: a battery on a disconnected row is the frozen cache. Counted, then dropped. */
    if (!connected) {
      if (batt !== null) dropped += 1;
      continue;
    }
    rows.push({
      tMs,
      name: c[1],
      addr: (c[8] || '').trim() || null, // group on the MAC: a rename split one sensor into two keys
      batt,
      rssi: num(c[3]),
      epoch: num(c[7]),
      framesDropped: num(c[5])
    });
  }
  return { rows, seen, droppedDisconnectedBattery: dropped };
}

/** OXYFRAME: `Phone timestamp;duration_s;pi_pct;motion;spo2;pr;contact;battery_pct;batt_state;flag;…` */
export function parseOxyframe(text, tMsOf) {
  const rows = [];
  let header = false;
  for (const line of text.split('\n')) {
    if (!line || line[0] === '#') continue;
    if (!header) {
      header = true;
      continue;
    }
    const c = line.split(';');
    if (c.length < 10) continue;
    const tMs = tMsOf(c[0]);
    if (tMs === null) continue;
    rows.push({ tMs, pi: num(c[2]), motion: num(c[3]), contact: num(c[6]), batt: num(c[7]) });
  }
  return { rows };
}

/* ── binning. One point per (key, night, clock hour): the night's battery median in that hour and
      the night's outcome in that hour (§5 step 3). `night` is the capture folder name. ──────── */
export function binLink(perFile) {
  const bins = new Map(); // key|night|hour -> accumulator
  for (const { night, rows } of perFile) {
    /* `link_epoch` is per connection and restarts per file, so only POSITIVE deltas inside one file
       are drops. A decrease is a new file's counter, not a reconnect. */
    const lastEpoch = new Map();
    for (const r of rows) {
      if (!r.addr) continue;
      const hour = new Date(r.tMs).getUTCHours(); // floating tMs ⇒ getUTC* is the wall clock (§5.2)
      const k = `${r.addr}|${night}|${hour}`;
      let b = bins.get(k);
      if (!b) {
        b = { addr: r.addr, name: r.name, night, hour, batt: [], rssi: [], drops: 0, n: 0 };
        bins.set(k, b);
      }
      b.n += 1;
      if (r.batt !== null) b.batt.push(r.batt);
      /* A zero or positive dBm is a BlueZ sentinel, not a reading (VIGIL-PPG-GRID-AUDIT §4). */
      if (r.rssi !== null && r.rssi < 0 && r.rssi >= -127) b.rssi.push(r.rssi);
      if (r.epoch !== null) {
        const prev = lastEpoch.get(r.addr);
        if (prev !== undefined && r.epoch > prev) b.drops += r.epoch - prev;
        lastEpoch.set(r.addr, r.epoch);
      }
    }
  }
  const out = [];
  for (const b of bins.values()) {
    const connHours = (b.n * LINK_CADENCE_S) / 3600;
    out.push({
      key: b.addr,
      name: b.name,
      night: b.night,
      hour: b.hour,
      battery: median(b.batt),
      /* A span under a tenth of an hour cannot carry a per-hour rate; the rate is null, not 0 (§∅). */
      drops_per_connected_hour: connHours >= 0.1 ? b.drops / connHours : null,
      rssi_median_dbm: median(b.rssi),
      rows: b.n
    });
  }
  return out;
}

export function binOxyframe(perFile) {
  const bins = new Map();
  for (const { night, key, rows } of perFile) {
    for (const r of rows) {
      const hour = new Date(r.tMs).getUTCHours();
      const k = `${key}|${night}|${hour}`;
      let b = bins.get(k);
      if (!b) {
        b = { key, night, hour, batt: [], pi: [], contact: 0, contactN: 0, n: 0 };
        bins.set(k, b);
      }
      b.n += 1;
      if (r.batt !== null) b.batt.push(r.batt);
      if (r.pi !== null) b.pi.push(r.pi);
      if (r.contact !== null) {
        b.contactN += 1;
        if (r.contact === 1) b.contact += 1;
      }
    }
  }
  const out = [];
  for (const b of bins.values())
    out.push({
      key: b.key,
      name: 'Wellue O2Ring (OXYFRAME)',
      night: b.night,
      hour: b.hour,
      battery: median(b.batt),
      pi_pct_median: median(b.pi),
      contact_share: b.contactN ? b.contact / b.contactN : null,
      rows: b.n
    });
  return out;
}

/* ── §5 steps 4–5 and §6, for one device key and one outcome field. ───────────────────────── */
export function analyse(points, outcome) {
  const strata = new Map();
  for (const p of points) {
    if (p.battery === null || p[outcome] === null || p[outcome] === undefined) continue;
    const k = String(p.hour);
    if (!strata.has(k)) strata.set(k, []);
    strata.get(k).push({ night: p.night, b: p.battery, y: p[outcome] });
  }
  const used = [];
  const underpowered = [];
  for (const [hour, pts] of [...strata].sort((a, b) => +a[0] - +b[0])) {
    /* One night may contribute one point to one stratum; a repeated night would weight it twice. */
    const byNight = new Map();
    for (const p of pts) if (!byNight.has(p.night)) byNight.set(p.night, p);
    const rows = [...byNight.values()];
    if (rows.length < MIN_NIGHTS_PER_STRATUM) {
      underpowered.push({ hour: +hour, nights: rows.length });
      continue;
    }
    const rho = spearman(
      rows.map((r) => r.b),
      rows.map((r) => r.y)
    );
    if (rho === null) {
      underpowered.push({ hour: +hour, nights: rows.length, reason: 'no rank order in one column' });
      continue;
    }
    const bs = rows.map((r) => r.b);
    used.push({
      hour: +hour,
      nights: rows.length,
      rho: +rho.toFixed(4),
      battery_min: Math.min(...bs),
      battery_max: Math.max(...bs)
    });
  }
  if (used.length < MIN_STRATA)
    return { call: 'UNDERPOWERED', reason: `${used.length} stratum/strata reached ${MIN_NIGHTS_PER_STRATUM} nights; ${MIN_STRATA} are required`, strata: used, underpowered };
  const wsum = used.reduce((a, s) => a + s.nights, 0);
  const rho = used.reduce((a, s) => a + s.rho * s.nights, 0) / wsum;
  const spread = Math.max(...used.map((s) => s.battery_max)) - Math.min(...used.map((s) => s.battery_min));
  const pos = used.filter((s) => s.rho > 0).length;
  const neg = used.filter((s) => s.rho < 0).length;
  const agree = Math.max(pos, neg) / used.length;
  const base = {
    pooled_rho: +rho.toFixed(4),
    strata: used,
    underpowered,
    nights_total: wsum,
    battery_spread_pp: +spread.toFixed(1),
    sign_agreement: +agree.toFixed(3)
  };
  if (spread < MIN_BATTERY_SPREAD_PP) return { ...base, call: 'INCONCLUSIVE', reason: 'battery-range-too-narrow' };
  if (Math.abs(rho) >= RHO_PRESENT && agree >= SIGN_AGREE_SHARE) return { ...base, call: 'PRESENT', reason: null };
  return {
    ...base,
    call: 'ABSENT_AT_THIS_POWER',
    reason: `pooled rho ${rho.toFixed(3)} over ${used.length} strata and ${wsum} night-points, battery ${spread.toFixed(0)} pp wide`
  };
}

/* ── corpus walk ────────────────────────────────────────────────────────────────────────────── */

/** The device key of an OXYFRAME file: `<vendor>_<model>_<SERIAL>_<stamp>_OXYFRAME.txt`.
 *
 * BY FIELD POSITION, NOT BY DIGIT COUNT. The filename carries a 14-digit stamp beside the serial,
 * and this tool has no business reading a time out of a name — `DexClock.fileStamp` owns that
 * spelling (Clock Contract §4, anchor source 2), and a second reader of it is a second parser. The
 * serial is the third field from the end, so position answers the question and no stamp is touched.
 */
export function oxyframeKey(name) {
  const parts = basename(String(name))
    .replace(/\.txt$/, '')
    .split('_');
  const serial = parts.length >= 3 ? parts[parts.length - 3] : '';
  return serial || 'O2RING'; /* a name that carries no serial field is still ONE device key */
}
export function collect(capturesDir, tMsOf, { at = null } = {}) {
  /* THE WALK PUBLISHES WHAT IT WALKED. A night count is not a population: the verdict names the
     root, the rule that admitted a folder and the folders the rule rejected. */
  const snap = snapshotNights(capturesDir, { at });
  /* THE NIGHT LIST COMES OUT OF THE SNAPSHOT. A second hand-rolled walk of the same root could
     disagree with the population this run publishes, and then neither number would be the truth. */
  const nights = snap.nights.slice().sort();
  if (!nights.length) throw new Error(`battery-quality-study: no YYYY-MM-DD night folder under ${capturesDir}`);
  const link = [];
  const oxy = [];
  let droppedDisc = 0;
  let linkFiles = 0;
  let oxyFiles = 0;
  let framesDroppedRows = 0;
  let linkRows = 0;
  const seen = new Map();
  for (const night of nights) {
    const dir = join(capturesDir, night);
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (/_LINK\.csv$/.test(f)) {
        const r = parseLink(readFileSync(p, 'utf8'), tMsOf);
        linkFiles += 1;
        linkRows += r.rows.length;
        droppedDisc += r.droppedDisconnectedBattery;
        for (const [k, v] of r.seen) if (!seen.has(k)) seen.set(k, v);
        framesDroppedRows += r.rows.filter((x) => x.framesDropped !== null).length;
        link.push({ night, rows: r.rows });
      } else if (/OXYFRAME\.txt$/.test(f)) {
        const r = parseOxyframe(readFileSync(p, 'utf8'), tMsOf);
        oxyFiles += 1;
        oxy.push({ night, key: oxyframeKey(f), rows: r.rows });
      }
    }
  }
  const population = populationVerdict(snap, snap, { tool: TOOL, at, evidence: [TOOL] });
  return { nights, population, link, oxy, seen, droppedDisc, linkFiles, oxyFiles, framesDroppedRows, linkRows };
}

const LINK_OUTCOMES = ['drops_per_connected_hour', 'rssi_median_dbm'];
const OXY_OUTCOMES = ['pi_pct_median', 'contact_share'];

export function study(c) {
  const linkPts = binLink(c.link);
  const oxyPts = binOxyframe(c.oxy);
  const arms = [];
  const byKey = new Map();
  for (const p of linkPts) {
    if (!byKey.has(p.key)) byKey.set(p.key, []);
    byKey.get(p.key).push(p);
  }
  for (const [key, pts] of [...byKey].sort()) {
    const name = pts[0].name;
    /* A device with no connected row and no battery cannot enter any arm (COOSPO, §2). */
    if (!pts.some((p) => p.battery !== null)) {
      arms.push({ device: name, key, source: 'LINK', outcome: null, call: 'NOT_RUN', reason: 'no connected row carries a battery percent' });
      continue;
    }
    for (const o of LINK_OUTCOMES) arms.push({ device: name, key, source: 'LINK', outcome: o, ...analyse(pts, o) });
  }
  /* A DEVICE THAT NEVER CONNECTED PRODUCES NO POINT, so a per-point walk omits it silently. The
     corpus names it, so the report must say it was not run and why (§∅: absence is reported). */
  for (const [key, name] of [...(c.seen || new Map())].sort())
    if (!byKey.has(key))
      arms.push({
        device: name,
        key,
        source: 'LINK',
        outcome: null,
        call: 'NOT_RUN',
        reason: 'the corpus names this device, and no row of it is connected — it carries no battery percent and no RSSI'
      });

  const oxyByKey = new Map();
  for (const p of oxyPts) {
    if (!oxyByKey.has(p.key)) oxyByKey.set(p.key, []);
    oxyByKey.get(p.key).push(p);
  }
  for (const [key, pts] of [...oxyByKey].sort()) for (const o of OXY_OUTCOMES) arms.push({ device: pts[0].name, key, source: 'OXYFRAME', outcome: o, ...analyse(pts, o) });

  /* The two outcomes §4 declares unrunnable are REPORTED as NOT_RUN, never omitted. */
  arms.push({
    device: 'all',
    key: null,
    source: 'LINK',
    outcome: 'frames_dropped',
    call: 'NOT_RUN',
    reason: `the column is never written: ${c.framesDroppedRows} of ${c.linkRows} connected rows carry a value`
  });
  arms.push({
    device: 'all',
    key: null,
    source: 'raw streams',
    outcome: 'ecg_ppg_quality_flags',
    call: 'NOT_RUN',
    reason: 'a DSP pass per night, outside this unit (§4)'
  });
  return { arms, linkPts: linkPts.length, oxyPts: oxyPts.length };
}

export function verdictFor(c, s, { commit = null, at = new Date().toISOString() } = {}) {
  const decided = s.arms.filter((a) => a.call === 'PRESENT' || a.call === 'ABSENT_AT_THIS_POWER');
  const short = s.arms.filter((a) => a.call === 'INCONCLUSIVE' || a.call === 'UNDERPOWERED');
  const notRun = s.arms.filter((a) => a.call === 'NOT_RUN');
  const present = s.arms.filter((a) => a.call === 'PRESENT');
  const eligible = s.arms.length - notRun.length;
  const status = decided.length === 0 ? 'UNDERPOWERED' : short.length ? 'SHORTFALL' : 'PASS';
  return {
    schema: 'tepna.verdict/1',
    gate: 'battery-quality-study',
    status,
    scope: 'internal',
    population: { checked: decided.length, eligible, excluded: eligible - decided.length },
    criterion: { name: 'pooled_spearman_rho_battery_vs_quality', threshold: RHO_PRESENT, unit: 'rho', direction: 'gte' },
    result: {
      nights: c.nights.length,
      link_files: c.linkFiles,
      oxyframe_files: c.oxyFiles,
      connected_link_rows: c.linkRows,
      disconnected_battery_rows_dropped: c.droppedDisc,
      arms_present_count: present.length,
      arms_present: present.map((a) => `${a.device} · ${a.outcome} · rho ${a.pooled_rho}`),
      population_scope: c.population ?? null,
      arms: s.arms
    },
    evidence: ['tools/battery-quality-study.mjs', 'briefs/BATTERY-VS-SIGNAL-QUALITY-2026-11-29-BRIEF.md', '<captures>/<night>/*_LINK.csv', '<captures>/<night>/*_OXYFRAME.txt'],
    reason: short.length ? short.map((a) => `${a.device} · ${a.outcome}: ${a.reason}`).join(' | ') : null,
    producedBy: { tool: 'tools/battery-quality-study.mjs', commit, ...(commit ? {} : { commitReason: 'not run inside a git tree' }) },
    at
  };
}

function headCommit() {
  try {
    return (
      execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] })
        .toString()
        .trim() || null
    );
  } catch (_e) {
    return null;
  }
}

function selftest() {
  let fails = 0;
  /* The helper counts. A TYPED total cannot fall when an assertion is deleted (selftest-all.mjs). */
  let legs = 0;
  const ok = (what, got, want) => {
    legs += 1;
    const g = JSON.stringify(got),
      w = JSON.stringify(want);
    if (g === w) console.log(`  ok   ${what}`);
    else {
      fails += 1;
      console.log(`  FAIL ${what}\n       got  ${g}\n       want ${w}`);
    }
  };
  ok('mid-ranks average a tie', ranks([3, 1, 1, 7]), [3, 1.5, 1.5, 4]);
  ok('a perfect rank order is rho 1', spearman([1, 2, 3, 4], [10, 20, 30, 40]), 1);
  ok('a reversed order is rho -1', spearman([1, 2, 3, 4], [40, 30, 20, 10]), -1);
  ok('a constant column has no rho — null, not 0', spearman([1, 2, 3, 4], [5, 5, 5, 5]), null);
  ok('median of an even list', median([4, 1, 3, 2]), 2.5);
  ok('median of nothing is null', median([]), null);

  const tMsOf = (raw) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?$/.exec(raw);
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], 0) : null;
  };
  const head = '# adapter=X hci=hci0\nPhone timestamp;device;connected;rssi_dbm;battery_pct;frames_dropped;frames_duplicated;link_epoch;address\n';
  const link = parseLink(
    head +
      '2026-10-05T01:00:00.000;Ring;1;-70;88;;;3;AA:BB\n' +
      '2026-10-05T01:00:25.000;Ring;0;;88;;;3;AA:BB\n' + // the frozen cache
      '2026-10-05T01:00:50.000;Ring;1;0;87;;;5;AA:BB\n' + // a 0 dBm sentinel
      'not-a-stamp;Ring;1;-70;80;;;5;AA:BB\n',
    tMsOf
  );
  ok('a disconnected battery row is dropped and counted', [link.rows.length, link.droppedDisconnectedBattery], [2, 1]);
  const binned = binLink([{ night: '2026-10-05', rows: link.rows }]);
  ok('one bin, battery median over the connected rows', [binned.length, binned[0].battery], [1, 87.5]);
  ok('a 0 dBm sentinel never enters the RSSI median', binned[0].rssi_median_dbm, -70);
  ok('two positive epoch deltas sum to 2 drops over a sub-tenth-hour span ⇒ null rate', binned[0].drops_per_connected_hour, null);

  /* A planted monotone relation must come back PRESENT, and a flat one must not. */
  const pts = [];
  for (let h = 0; h < 4; h += 1) for (let n = 0; n < 6; n += 1) pts.push({ night: `n${n}`, hour: h, battery: 40 + n * 10, pi_pct_median: 1 + n * 0.5, contact_share: 0.9 });
  const up = analyse(pts, 'pi_pct_median');
  ok('a planted monotone relation is PRESENT with rho 1', [up.call, up.pooled_rho, up.strata.length], ['PRESENT', 1, 4]);
  const flat = analyse(pts, 'contact_share');
  ok('a flat outcome gives no rho in any stratum ⇒ UNDERPOWERED', flat.call, 'UNDERPOWERED');
  const narrow = pts.map((p) => ({ ...p, battery: 96 + (p.battery - 40) / 50 }));
  ok('a 1 pp battery spread is INCONCLUSIVE, never a null result', analyse(narrow, 'pi_pct_median').reason, 'battery-range-too-narrow');
  const few = pts.filter((p) => p.hour < 2 && +p.night.slice(1) < 4);
  ok('four nights miss the stratum floor ⇒ UNDERPOWERED', analyse(few, 'pi_pct_median').call, 'UNDERPOWERED');

  const never = parseLink(head + '2026-10-05T01:00:00.000;Mute;0;;;;;;CC:DD\n', tMsOf);
  ok('the OXYFRAME device key is the serial field, read by position', oxyframeKey('Wellue_O2Ring-S_S8AW2100_20261005203501_OXYFRAME.txt'), 'S8AW2100');
  ok('…and a name with no serial field still yields one key', oxyframeKey('OXYFRAME.txt'), 'O2RING');
  ok('a device that never connects is still SEEN by name and address', [...never.seen], [['CC:DD', 'Mute']]);
  const armsNever = study({ link: [{ night: '2026-10-05', rows: [] }], oxy: [], seen: never.seen, framesDroppedRows: 0, linkRows: 0 }).arms;
  ok(
    'and it leaves a NOT_RUN arm rather than vanishing from the report',
    armsNever.filter((a) => a.device === 'Mute').map((a) => a.call),
    ['NOT_RUN']
  );

  const v = verdictFor(
    { nights: ['2026-10-05'], linkFiles: 1, oxyFiles: 0, linkRows: 2, droppedDisc: 1, framesDroppedRows: 0 },
    { arms: [{ device: 'Ring', outcome: 'pi_pct_median', call: 'PRESENT', pooled_rho: 1 }], linkPts: 1, oxyPts: 0 },
    { commit: 'deadbeef', at: '2026-01-01T00:00:00Z' }
  );
  ok('the verdict validates under verdict.js', Verdict.validate(v).ok, true);
  ok('…and a PASS needs every eligible arm decided', v.status, 'PASS');
  const sv = sampleVerdict({ commit: 'deadbeef', at: '2026-01-01T00:00:00Z' });
  ok('the corpus-free sample verdict validates too', Verdict.validate(sv).ok, true);
  ok('…and it carries the planted PRESENT arm', [sv.status, sv.result.arms_present.length], ['PASS', 1]);
  console.log(fails ? `\n${fails} of ${legs} failed` : `\n${legs} assertions passed`);
  return fails ? 1 : 0;
}

function report(c, s, v) {
  const L = [];
  L.push(`battery-quality-study — ${c.nights.length} nights, ${c.linkFiles} LINK files, ${c.oxyFiles} OXYFRAME files`);
  L.push(`connected LINK rows ${c.linkRows}; disconnected battery rows dropped ${c.droppedDisc} (§3)`);
  L.push('');
  L.push(
    `${'device'.padEnd(26)} ${'source'.padEnd(9)} ${'outcome'.padEnd(26)} ${'call'.padEnd(21)} ${'rho'.padStart(7)} ${'strata'.padStart(6)} ${'nights'.padStart(6)} ${'spread'.padStart(6)} ${'sign'.padStart(5)}`
  );
  for (const a of s.arms)
    L.push(
      `${String(a.device).padEnd(26)} ${String(a.source).padEnd(9)} ${String(a.outcome ?? '—').padEnd(26)} ${a.call.padEnd(21)} ${String(a.pooled_rho ?? '—').padStart(7)} ${String(a.strata ? a.strata.length : '—').padStart(6)} ${String(a.nights_total ?? '—').padStart(6)} ${String(a.battery_spread_pp ?? '—').padStart(6)} ${String(a.sign_agreement ?? '—').padStart(5)}` +
        (a.reason ? `\n    ↳ ${a.reason}` : '')
    );
  L.push('');
  L.push(`verdict ${v.status} — checked ${v.population.checked} of ${v.population.eligible} eligible arms`);
  return L.join('\n');
}

/* A CORPUS-FREE verdict, for the adoption gate and for a reader with no captures directory. The
   numbers are the planted ones of the selftest, not a measurement, and `scope` stays internal. */
export function sampleVerdict({ commit = null, at = new Date().toISOString() } = {}) {
  const pts = [];
  for (let h = 0; h < 4; h += 1) for (let n = 0; n < 6; n += 1) pts.push({ night: `n${n}`, hour: h, battery: 40 + n * 10, pi_pct_median: 1 + n * 0.5, contact_share: 0.9 });
  const c = { nights: ['sample'], linkFiles: 0, oxyFiles: 1, linkRows: 0, droppedDisc: 0, framesDroppedRows: 0, seen: new Map() };
  const s = {
    arms: [{ device: 'planted ring', key: 'SAMPLE', source: 'OXYFRAME', outcome: 'pi_pct_median', ...analyse(pts, 'pi_pct_median') }],
    linkPts: 0,
    oxyPts: pts.length
  };
  return verdictFor(c, s, { commit, at });
}

function main(argv) {
  if (argv.includes('--selftest')) return selftest();
  if (argv.includes('--verdict-sample')) {
    const v = sampleVerdict({ commit: headCommit() });
    const chk = Verdict.validate(v);
    if (!chk.ok) throw new Error(`battery-quality-study: the sample verdict is invalid — ${chk.errors.join(' | ')}`);
    console.log(JSON.stringify(v, null, 2));
    return 0;
  }
  const i = argv.indexOf('--captures');
  const dir = i >= 0 ? argv[i + 1] : process.env.DEX_CAPTURES;
  if (!dir) {
    console.error('battery-quality-study: --captures <dir> (or DEX_CAPTURES) is required — it refuses to guess a corpus');
    return 2;
  }
  const c = collect(dir, loadClock());
  const s = study(c);
  const v = verdictFor(c, s, { commit: headCommit() });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error(`battery-quality-study: the verdict is invalid under verdict.js — ${chk.errors.join(' | ')}`);
  console.log(argv.includes('--json') ? JSON.stringify(v, null, 2) : report(c, s, v));
  return v.status === 'FAIL' ? 1 : 0;
}

if (IS_CLI) process.exit(main(process.argv.slice(2)));
