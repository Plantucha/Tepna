// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
// stitch-31d-run.mjs — server-side 31-day fused-tool compute.
//
// Reads /srv/tepna/stitched/<tool>/MANIFEST.json + SIDECARS.json, runs the
// tool's engine PER NIGHT (co-location holds within a night), aggregates
// across nights (median + bootstrap 95% CI), writes RESULT.json. The browser
// never sees the multi-GB concatenation; it displays the precomputed result.
//
// The stitched files still exist for display as one timeline, but the engine
// never sees the concatenated series: TCH assumes three co-located datasets,
// and a 31-day stitch with 30 inter-night gaps violates this (Anthes &
// Rieckh 2018). Per-night computation, then aggregate.
//
// Null-gap nights are absent from the aggregation, never zero-filled
// (absence contract). Clock corrections from SIDECARS.json apply per night.
//
// WRITE-ROOT READING (brief WRITE-ROOT-ADOPTION-2026-11-03 §3, `pending` row 2026-12-17). The run
// writes `RUN.json` and `RESULT.json` beside the stitched data that it read, under `--stitched-dir`.
// The default is a server folder outside each checkout, and `--selftest` writes under `os.tmpdir()`.
// The row stays pending, as the brief asks.

import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { populationVerdict, ruleLine, snapshotNights } from './corpus-scope-core.mjs';
import { loadRealm } from './tch-firmware-reference.mjs';
import { readRunsSidecar, runsSidecarPath, validityLine } from './trio-fold-validity.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const AS = require(join(ROOT, 'analysis-stats.js'));
/* ══ ONE PARSER, ONE AXIS ══════════════════════════════════════════════════════
   §🔒.2 rule 4: a vendor stamp is parsed by regex, never by `Date.parse`, which reads a zoneless
   stamp as an instant in the VIEWER's zone. The Verity corner below is derived through `parsePPG`,
   which returns floating wall-clock `tMs`, so the two column corners had to float too: measured on
   this box (EST), `Date.parse('2026-10-16T23:10:08.000')` and `Date.UTC(2026, 9, 16, 23, 10, 8)`
   differ by 14400000 ms, and three corners 4 h apart share no second at all. */
const DexClock = require(join(ROOT, 'clock.js'));

const STITCHED_DEFAULT = '/srv/tepna/stitched';
const CAPTURES_DEFAULT = '/srv/tepna/captures';
const GAP_MARKER = '#GAP';
const QUIET_SEC = 1800; // no file writes in captures/ for 30 min = quiet
/* THE SEVEN REFUSAL REASONS A NIGHT CAN CARRY, declared so `gaps_by_status` publishes a zero for
   every reason this run met no night for (report 441 A1). */
const GAP_STATUSES = ['gap', 'no-rows', 'parse-error', 'verity-no-hr', 'shared-seconds', 'clock-unusable', 'no-overlap'];

/* ══ THE VERITY CORNER IS DERIVED, NEVER READ OFF A COLUMN ══════════════════════════════
   CLAUDE.md "Honest HR": the Verity onboard `_HR.txt` is all-zero and `_PPI.txt` is often
   header-only, so the Verity corner is DERIVED from the raw `_PPG.txt` — PPGDSP 3-LED consensus,
   then `buildPPI`, then Malik `correctRR`. This leg used to ask that raw file for an `HR` column and
   then for a `pulse` column. The raw file carries three optical channels and ambient light and
   neither name, so both reads failed, every night read `parse-error`, and the run published "no
   night produced a hat" and exit 1 — a sentence about the recordings, over a column that was never
   there (row 2026-11-07-the-3corner-verity-leg-reads-raw-ppg-for-hr).

   THE DERIVATION IS NOT REIMPLEMENTED HERE. `sensor-trio-worker.js ppgHrMapReal` is the shipped
   chain, and `tch-firmware-reference.mjs loadRealm` is the realm that carries every module it
   dereferences. A second load list here is the drift that nulled this same corner on 114 nights
   when one realm fell behind `consensus-dissent.js`. */
const PPG_MAX_BYTES = 400e6; // V8 caps one string near 512 MB: refuse by name, never throw mid-run

function ppgTooLarge(bytes) {
  return Number.isFinite(bytes) && bytes > PPG_MAX_BYTES;
}

/* The worker's HR map is keyed in epoch SECONDS (`secFloor` divides by 1000), and every pair list in
   this tool is `[epochMs, value]`, which `toPerSecond` floors by 1000 again. The multiply is what
   keeps one night's three corners on one axis. */
function hrMapToPairs(hr) {
  const pairs = [];
  for (const [sec, v] of hr) if (Number.isFinite(sec) && Number.isFinite(v)) pairs.push([sec * 1000, v]);
  return pairs;
}

/* One night's Verity HR from its raw PPG. Returns `{ pairs, gaps }` like `parseNightFile`, or
   `{ pairs: [], gaps: 0, error }` naming the stage that refused — never a zero-filled corner. */
function verityHrFromPPG(realm, ppgPath, validity) {
  let size = null;
  try {
    size = statSync(ppgPath).size;
  } catch (e) {
    return { pairs: [], gaps: 0, error: `verity PPG unreadable (${(e && e.code) || 'stat failed'})` };
  }
  if (ppgTooLarge(size)) return { pairs: [], gaps: 0, error: `verity PPG ${size} bytes over the ${PPG_MAX_BYTES} byte read bound` };
  let text;
  try {
    text = readFileSync(ppgPath, 'utf8');
  } catch (e) {
    return { pairs: [], gaps: 0, error: `verity PPG unreadable (${(e && e.code) || 'read failed'})` };
  }
  /* A file that NAMES its columns and names no optical channel is not raw PPG, and the chain's own
     "parsePPG empty" would not say which file it was handed. A headerless layout is left to the
     parser, which votes on the layout itself. */
  const nl = text.indexOf('\n');
  const head = nl > 0 ? text.slice(0, nl) : text.slice(0, 200);
  if (/timestamp/i.test(head) && !/channel\s*\d/i.test(head)) {
    return { pairs: [], gaps: 0, error: `not raw PPG: header is [${head.trim().slice(0, 120)}] and names no optical channel` };
  }
  // ∅ Validity travels out of band. An absent sidecar is UNKNOWN validity, never "no blanking".
  const sc = readRunsSidecar(ppgPath, 'PPG', { tally: validity });
  realm.__ppgText = text;
  realm.__ppgRuns = sc.runsText;
  const out = vm.runInContext('ppgHrMapReal(__ppgText, null, __ppgRuns)', realm);
  realm.__ppgText = null; // a night of raw PPG is hundreds of MB: do not hold it across nights
  const hr = out && out.hr ? out.hr : out;
  if (!hr || typeof hr.entries !== 'function' || !hr.size) {
    /* NAME THE THROW. The worker records its own failing stage in `__ppgErr`, and a bare refusal
       would report a missing module or a flat signal as a fact about the night. */
    return { pairs: [], gaps: 0, error: `verity HR map: ${realm.__ppgErr || 'no map and no reason'}` };
  }
  return { pairs: hrMapToPairs(hr), gaps: 0 };
}

function usage() {
  console.error('usage: node tools/stitch-31d-run.mjs <tool> [--force] [--stitched-dir <dir>] [--captures-dir <dir>]');
  console.error('  tool: 3corner | 3corner_fused | pat_h10_verity | pat_h10_o2ring | pat_verity_o2ring | pat_fused');
  process.exit(2);
}

function parseArgs(argv) {
  const out = { tool: null, force: false, selftest: false, stitchedDir: STITCHED_DEFAULT, capturesDir: CAPTURES_DEFAULT };
  if (argv.includes('--selftest')) out.selftest = true;
  if (argv.includes('--verdict-sample')) out.verdictSample = true;
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--force') out.force = true;
    else if (a === '--stitched-dir' && argv[i + 1]) out.stitchedDir = argv[++i];
    else if (a === '--captures-dir' && argv[i + 1]) out.capturesDir = argv[++i];
    else if (a === '--selftest') {
    } // handled above via argv.includes
    else if (a === '--verdict-sample') {
    } // handled above via argv.includes
    else if (!a.startsWith('--')) rest.push(a);
    else {
      console.error(`unknown flag: ${a}`);
      usage();
    }
  }
  if (!out.selftest && !out.verdictSample && rest.length !== 1) usage();
  if (out.selftest) return out;
  if (out.verdictSample) return out;
  out.tool = rest[0];
  const valid = ['3corner', '3corner_fused', 'pat_h10_verity', 'pat_h10_o2ring', 'pat_verity_o2ring', 'pat_fused'];
  if (!valid.includes(out.tool)) {
    console.error(`unknown tool: ${out.tool}`);
    usage();
  }
  return out;
}

/* ⚠️ A REFUSED DAY MUST NOT READ AS THE LAST RESULT. The quiet guard exits 3, the systemd unit lists
   3 as a success (deliberately — a refusal is a retry, not a fault), and the runner wrote nothing at
   all. So `RESULT.json` kept the `at` of whichever day last computed, the monitor served that file
   unchanged, and a reader could not tell a refused day from a day that ran. §∅: an output over
   absent input reports the absence, with a named reason.

   This marker states what the LAST run did, beside the result that run left in place. `resultAt` is
   the `at` of the `RESULT.json` on disk when the marker is written, and it is `null` when no result
   exists — never today's date, which would read as a result nobody computed.

   One path writes no marker: exit 2, no `MANIFEST.json`. That exit is NOT in `SuccessExitStatus`, so
   systemd reports it and the operator sees a failed unit. The marker exists for the paths systemd
   calls a success. */
function writeRunMarker(toolDir, tool, outcome, reason) {
  let resultAt = null;
  try {
    resultAt = JSON.parse(readFileSync(join(toolDir, 'RESULT.json'), 'utf8')).at ?? null;
  } catch {
    /* no result yet, or one this runner cannot parse: the absence stays null */
  }
  const marker = {
    schema: 'tepna.stitch-run/1',
    tool,
    at: new Date().toISOString(),
    outcome,
    reason: reason ?? null,
    resultAt
  };
  writeFileSync(join(toolDir, 'RUN.json'), `${JSON.stringify(marker, null, 2)}\n`);
  return marker;
}

// Quiet-hours guard: refuse when capture is active (recent writes in captures/).
// A running capture means the solid-night set may change mid-compute.
/* ONE WALK, NOT TWO. The guard listed the captures root by hand while the population verdict
   snapshotted the same root a few lines later, so the two could disagree about which nights exist and
   the published population would describe neither. The caller hands in the nights the run READS: the
   manifest's. Measured on the capture box 2026-11-07: the guard read the newest three night folders, and
   the daemon writes box logs (CLOCK, LINK, RADIOCLOCK) into the open folder all day. So the run refused
   at every hour, and no RESULT.json was ever written. */
function captureActive(capturesDir, nights) {
  const cutoff = Date.now() - QUIET_SEC * 1000;
  try {
    for (const n of nights) {
      const nd = join(capturesDir, n);
      let entries;
      try {
        entries = readdirSync(nd);
      } catch {
        continue;
      }
      for (const e of entries) {
        try {
          const st = statSync(join(nd, e));
          if (st.mtimeMs > cutoff) return true;
        } catch {
          /* race: file vanished; ignore */
        }
      }
    }
  } catch {
    return false;
  } // captures dir unreadable: not our call to refuse
  return false;
}

// Parse a stitched file into [epochMs, value] pairs, skipping GAP rows.
// Returns { pairs, gaps } where gaps counts skipped gap markers.
function parseStitched(path, tsCol, valCol, delimiter) {
  const pairs = [];
  let gaps = 0;
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return { pairs, gaps, error: 'unreadable' };
  }
  const lines = text.split('\n');
  // `''.split` gives one empty line, so a length test never found the empty file.
  if (lines.every((l) => !l.trim() || l.startsWith('#'))) return { pairs, gaps, error: 'empty' };
  /* A raw night file can start with `# timebase=…` lines. The stitched output holds none before its
     header, and the raw file that the per-night path reads does (board #20028). */
  let h = 0;
  while (h < lines.length - 1 && lines[h].startsWith('#')) h++;
  const header = lines[h].split(delimiter).map((c) => c.trim());
  const ti = header.findIndex((c) => c.toLowerCase().includes(tsCol.toLowerCase()));
  const vi = header.findIndex((c) => c.toLowerCase().includes(valCol.toLowerCase()));
  if (ti < 0 || vi < 0) return { pairs, gaps, error: `columns not found (${tsCol}/${valCol})` };
  for (let i = h + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (line.startsWith(GAP_MARKER)) {
      gaps++;
      continue;
    } // null gap: absent, not zero
    const cells = line.split(delimiter);
    if (cells.length <= Math.max(ti, vi)) continue;
    const stamp = DexClock.parseTimestamp(cells[ti].trim());
    const ts = stamp ? stamp.tMs : NaN; // no stamp is absent, never now (§🔒.2 rule 6)
    const val = parseFloat(cells[vi].trim());
    if (!Number.isFinite(ts) || !Number.isFinite(val)) continue; // malformed row: skip, not zero
    pairs.push([ts, val]);
  }
  return { pairs, gaps };
}

// Apply per-night clock corrections. sidecars: { night: { clock_offsets: { device: skew_sec } } }.
// Each pair is shifted by the skew of its night. Pairs carry their night via the
// manifest's contributing order; here we apply a single global skew map keyed by
// device name fragment. Null skew = no correction (absent, not zero).
/* ── A CLOCK SKEW HAS THREE STATES, AND `!skewSec` HAD TWO (report 441 A1) ──────────────
   `if (!skewSec) return pairs;` folded an ABSENT sidecar entry, a MEASURED zero and an unusable value
   into one silent branch, so no caller could tell a corner that ran UNCORRECTED from one that needed
   no correction. ∅: `null` is the absence and carries its reason, a finite number (zero included) is
   a measurement, and anything else is neither, so it refuses.
   A night with an absent offset still runs. An absent correction is reduced COVERAGE and not a
   DISCONTINUITY (CLAUDE.md ∅, owner ruling 2026-09-17), so the entry names the corner, `result`
   counts the nights, and a no-overlap error quotes the list — which is the reader harm report 441
   §3 measured. */
function applyClock(pairs, skewSec) {
  if (skewSec === null || skewSec === undefined) return { pairs, corrected: false, skewSec: null, reason: 'SIDECARS.json holds no clock offset for this corner' };
  if (typeof skewSec !== 'number' || !Number.isFinite(skewSec)) return { pairs: null, corrected: false, skewSec: null, reason: `the clock offset is not a finite number: ${JSON.stringify(skewSec)}` };
  if (skewSec === 0) return { pairs, corrected: true, skewSec: 0, reason: null };
  const shiftMs = skewSec * 1000;
  return { pairs: pairs.map(([ts, v]) => [ts - shiftMs, v]), corrected: true, skewSec, reason: null };
}

// Bucket pairs into per-second means keyed by absolute epoch second.
function toPerSecond(pairs) {
  const map = new Map();
  for (const [ts, v] of pairs) {
    const s = secondOf(ts);
    if (!map.has(s)) map.set(s, []);
    map.get(s).push(v);
  }
  const out = new Map();
  for (const [s, vs] of map) out.set(s, vs.reduce((a, b) => a + b, 0) / vs.length);
  return out;
}

// Replacement for run3Corner: per-night TCH then aggregate.
// Rationale (literature: Anthes & Rieckh 2018): TCH assumes three co-located
// datasets. A 31-day stitched series with 30 inter-night gaps violates this.
// Compute per night (co-location holds), then aggregate across nights.

const N_BOOT = 1000; // bootstrap resamples for the 95% CI

// Median of a numeric array. Null for empty (absent, not zero).
function median(a) {
  if (!a.length) return null;
  const s = a.slice().sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Percentile bootstrap 95% CI for the median. Returns [lo, hi], or [null, null]
// when there are fewer than 3 values (CI needs N>=3 by the trio convention).
function bootstrapCI(vals) {
  if (vals.length < 3) return [null, null];
  const meds = [];
  for (let b = 0; b < N_BOOT; b++) {
    const sample = [];
    for (let i = 0; i < vals.length; i++) {
      sample.push(vals[Math.floor(Math.random() * vals.length)]);
    }
    meds.push(median(sample));
  }
  meds.sort((a, b) => a - b);
  const lo = meds[Math.floor(0.025 * N_BOOT)];
  const hi = meds[Math.floor(0.975 * N_BOOT)];
  return [lo, hi];
}

// Pearson correlation (reused from the old continuous version).
function pearson(a, b) {
  return AS.pearson(a, b);
}

// Run TCH for a single night's three parsed corner pair-lists.
// Returns { h10, verity, o2, neg, negVar, overlap_s, r } or { error }.
function tchOneNight(hPairs, vPairs, oPairs) {
  const h = toPerSecond(hPairs);
  const v = toPerSecond(vPairs);
  const o = toPerSecond(oPairs);
  const ks = [...h.keys()].filter((s) => v.has(s) && o.has(s)).sort((a, b) => a - b);
  if (ks.length < 12) return { error: `overlap ${ks.length} s < 12 s minimum` };
  const hh = [],
    vv = [],
    oo = [];
  for (const s of ks) {
    hh.push(h.get(s));
    vv.push(v.get(s));
    oo.push(o.get(s));
  }
  const one = hh.map(() => 1);
  const fused = AS.tchSigmasFused(hh, vv, oo, one, one, one);
  return {
    h10: fused.h10,
    verity: fused.verity,
    o2: fused.o2,
    neg: fused.neg,
    negVar: fused.negVar,
    overlap_s: ks.length,
    r: { hv: pearson(hh, vv), ho: pearson(hh, oo), vo: pearson(vv, oo) }
  };
}

// Parse a single night's raw file (not stitched). Same column logic as before.
function parseNightFile(path, tsCol, valCol, delimiter) {
  // Reuse parseStitched: it skips #GAP rows, and a raw night file has none.
  return parseStitched(path, tsCol, valCol, delimiter);
}

/* EVERY file of a night for one pattern, in the order of the start stamp in the name (Lark #20013 L1,
   ruled in #20030). This took the first name of an unsorted `readdirSync`, so a night with a reconnect
   was scored on one part and did not say so. The rule is that of `capture-host/stitch_31d.py`
   `_find_inputs`: a name with no stamp goes first, and the name decides a tie. The capture host writes
   14 digits, and Polar Sensor Logger splits them (`capture-host/writers.py`), so the two are read into
   one form (Tern #20045). */
const NAME_STAMP = /_((?:19|20)\d{6})_?(\d{6})_[^_]+$/;

function findNightInputs(nightDir, pattern) {
  // pattern like "Polar_H10_*_HR.txt": split on *, match prefix/suffix.
  const [prefix, suffix = ''] = pattern.split('*');
  let entries;
  try {
    entries = readdirSync(nightDir);
  } catch {
    return [];
  }
  const start = (n) => (NAME_STAMP.exec(n) || []).slice(1).join('');
  const key = (n) => `${start(n)}\u0000${n}`;
  return entries
    .filter((e) => e.startsWith(prefix) && e.endsWith(suffix))
    .sort((a, b) => (key(a) < key(b) ? -1 : 1))
    .map((e) => join(nightDir, e));
}

// The two reasons of a file that holds no row: only a header, or nothing at all.
const NO_ROW_REASONS = ['no rows', 'empty'];
const ALL_SHARED = 'each second is in two or more files'; // the files are good, and no second is left (Finch #21569)

/* One corner of one night, from all its files. A file that gives no pair is LOST under its reason, and
   the corner refuses only when each file is lost. `files` rides the night's entry, so a part night is
   visible. `overlaps` names a file that starts in or before the last second of an earlier one.

   TWO FILES THAT SHARE A SECOND DO NOT SAY WHICH ONE IS RIGHT (Tern #20540 F). `toPerSecond` took the
   mean of the two, and that mean is not a measurement. Such a second is absent from the corner,
   `shared_s` counts it, and the seconds that one file holds stay. */
const secondOf = (ts) => Math.floor(ts / 1000);

function readCorner(paths, readFile) {
  const files = { found: paths.length, read: 0, lost: [], overlaps: [], shared_s: 0 };
  const kept = [];
  const holders = new Map(); // second → how many files hold it
  let end = -Infinity;
  for (const path of paths) {
    const got = readFile(path);
    const reason = got.error || (got.pairs.length ? null : 'no rows');
    if (reason) {
      files.lost.push({ file: basename(path), reason });
      continue;
    }
    if (secondOf(got.pairs[0][0]) <= end) files.overlaps.push(basename(path));
    const seconds = new Set(got.pairs.map((p) => secondOf(p[0])));
    for (const s of seconds) {
      holders.set(s, (holders.get(s) || 0) + 1); // absence-ok: tally — a second with no key was held by no file yet
      if (s > end) end = s;
    }
    kept.push(got.pairs);
    files.read++;
  }
  const pairs = kept.flatMap((own) => own.filter((p) => holders.get(secondOf(p[0])) === 1));
  for (const n of holders.values()) if (n > 1) files.shared_s++;
  const lostReasons = [...new Set(files.lost.map((l) => l.reason))].join('; ');
  const error = pairs.length ? null : files.read ? ALL_SHARED : lostReasons;
  return { pairs, files, error };
}

function run3CornerPerNight(toolDir, manifest, sidecars, capturesDir) {
  const validity = {}; // the four sidecar states, one count for each PPG file that this run reads, so a night with a reconnect adds two
  const result = {
    tool: '3corner',
    at: new Date().toISOString(),
    model: 'per-night-then-aggregate',
    nights: [],
    validity,
    error: null
  };

  /* One realm for the run, built on first use: a night that never reaches the Verity leg pays
     nothing for it, and a realm that cannot be built refuses by name on every night. */
  let realm = null,
    realmErr = null;
  const verityRealm = () => {
    if (realm || realmErr) return realm;
    try {
      realm = loadRealm('host', 'device');
    } catch (e) {
      realmErr = (e && e.message) || String(e);
    }
    return realm;
  };

  const nights = manifest.nights || [];
  const patterns = Object.keys(manifest.inputs || {});
  // Identify the three corner patterns.
  const hrPat = patterns.find((p) => p.includes('H10') && p.includes('HR'));
  const ppgPat = patterns.find((p) => p.includes('VeritySense'));
  const spo2Pat = patterns.find((p) => p.includes('O2Ring-S') && p.includes('SPO2'));

  if (!hrPat || !ppgPat || !spo2Pat) {
    result.error = 'manifest missing a corner pattern';
    return result;
  }

  // Per-night clock skews from SIDECARS.json.
  const skewFor = (night, frags) => {
    const sc = (sidecars.sidecars || {})[night] || {};
    const offs = sc.clock_offsets || {};
    for (const [dev, skew] of Object.entries(offs)) {
      const low = dev.toLowerCase();
      /* THE DEVICE KEY MATCHES, AND `applyClock` JUDGES THE VALUE (report 441 A1). A `typeof` skip
         sat here, so a sidecar holding `"+3.2"` for this corner read exactly like a sidecar holding
         nothing for it. An unusable value is not an absent one. */
      if (frags.some((f) => low.includes(f))) return skew;
    }
    return null;
  };

  const perNight = [];
  for (const night of nights) {
    const nd = join(capturesDir, night);
    const hrPaths = findNightInputs(nd, hrPat);
    const ppgPaths = findNightInputs(nd, ppgPat);
    const spo2Paths = findNightInputs(nd, spo2Pat);
    const entry = { night, status: null };
    if (!hrPaths.length || !ppgPaths.length || !spo2Paths.length) {
      entry.status = 'gap'; // a corner missing: absent night, not zero
      perNight.push(entry);
      continue;
    }
    const hp = readCorner(hrPaths, (p) => parseNightFile(p, 'timestamp', 'HR [bpm]', ';'));
    const op = readCorner(spo2Paths, (p) => parseNightFile(p, 'Time', 'Pulse Rate', ','));
    entry.files = { h10: hp.files, o2: op.files };
    // The two summary corners first: they are a column read, and the Verity derivation is not.
    if (hp.error || op.error) {
      /* A file with no row is not a malformed file, so the two have a status each. A malformed corner
         names the night when the two corners differ. A corner with good files and no second left has a
         third status, and it names the night only when no other corner has an error. */
      const errors = [hp.error, op.error].filter((e) => e && e !== ALL_SHARED);
      const malformed = errors.find((e) => !e.split('; ').every((x) => NO_ROW_REASONS.includes(x)));
      entry.status = malformed ? 'parse-error' : errors.length ? 'no-rows' : 'shared-seconds';
      entry.error = malformed || errors[0] || ALL_SHARED;
      perNight.push(entry);
      continue;
    }
    const rlm = verityRealm();
    const vp = readCorner(ppgPaths, (p) => (rlm ? verityHrFromPPG(rlm, p, validity) : { pairs: [], error: `verity realm: ${realmErr}` }));
    entry.files.verity = vp.files;
    if (vp.error) {
      /* A DERIVATION THAT REFUSED, NOT A COLUMN THAT WAS MISSING. The two were one status, so a
         Verity stage failure read as a malformed file and the reason was the h10 leg's or the o2
         leg's by precedence. */
      entry.status = vp.error === ALL_SHARED ? 'shared-seconds' : 'verity-no-hr';
      entry.error = vp.error;
      perNight.push(entry);
      continue;
    }
    // Per-night clock correction (this night's skew, not a global median).
    const arms = {
      h10: applyClock(hp.pairs, skewFor(night, ['h10'])),
      verity: applyClock(vp.pairs, skewFor(night, ['verity', 'sense'])),
      o2: applyClock(op.pairs, skewFor(night, ['o2ring', 'wellue']))
    };
    const corners = Object.keys(arms);
    /* THE AXIS THE NIGHT RAN ON, ON THE NIGHT'S OWN ENTRY. No field named it before, so sigma was
       published over an axis no line in the artifact described. */
    entry.clock = {
      skewSec: { h10: arms.h10.skewSec, verity: arms.verity.skewSec, o2: arms.o2.skewSec },
      uncorrected: corners.filter((k) => !arms[k].corrected),
      reasons: Object.fromEntries(corners.filter((k) => arms[k].reason).map((k) => [k, arms[k].reason]))
    };
    const unusable = corners.filter((k) => arms[k].pairs === null);
    if (unusable.length) {
      /* AN UNUSABLE OFFSET REFUSES UNDER ITS OWN NAME, because the sidecar holds a value for this
         corner and the tool cannot apply it. Folding it into `gap` would report the night as absent
         data over a correction that exists. */
      entry.status = 'clock-unusable';
      entry.error = unusable.map((k) => `${k}: ${arms[k].reason}`).join('; ');
      perNight.push(entry);
      continue;
    }
    const tch = tchOneNight(arms.h10.pairs, arms.verity.pairs, arms.o2.pairs);
    if (tch.error) {
      entry.status = 'no-overlap';
      /* REPORT 441 §3: an absent correction can be the CAUSE of the no-overlap, so the error names
         the uncorrected corners rather than leaving the reader with the symptom alone. */
      entry.error = entry.clock.uncorrected.length ? `${tch.error} · uncorrected axis: ${entry.clock.uncorrected.join(', ')}` : tch.error;
      perNight.push(entry);
      continue;
    }
    entry.status = 'ok';
    entry.sigma = { h10: tch.h10, verity: tch.verity, o2: tch.o2 };
    entry.overlap_s = tch.overlap_s;
    entry.r = tch.r;
    entry.neg = tch.neg;
    perNight.push(entry);
  }

  result.nights = perNight;
  const ok = perNight.filter((e) => e.status === 'ok');
  result.n_nights = ok.length;
  result.n_gaps = perNight.length - ok.length;
  /* ── WHAT `n_gaps` DID NOT SAY (report 441 A1) ────────────────────────────────
     One word carried five refusal reasons, and no field counted the scored nights that ran on an
     uncorrected axis. A reader cannot weigh the aggregate without that second figure. */
  /* EVERY DECLARED REASON CARRIES A KEY, so a zero here measures "no night refused for this reason".
     An absent key reads instead as a reason the run never considered, which is the §∅ collapse this
     field exists to undo. A status outside the list still counts, under its own name. */
  result.gaps_by_status = {};
  for (const s of GAP_STATUSES) result.gaps_by_status[s] = 0;
  for (const e of perNight) {
    if (e.status === 'ok') continue;
    const prior = Object.hasOwn(result.gaps_by_status, e.status) ? result.gaps_by_status[e.status] : 0;
    result.gaps_by_status[e.status] = prior + 1;
  }
  /* A scored night can stand on a part of its files. Counted over the SCORED nights, beside them. */
  result.n_nights_with_lost_files = ok.filter((e) => Object.values(e.files).some((f) => f.lost.length)).length;
  result.n_nights_with_overlaps = ok.filter((e) => Object.values(e.files).some((f) => f.overlaps.length)).length;
  result.n_uncorrected_axis = ok.filter((e) => e.clock && e.clock.uncorrected.length).length;
  result.uncorrected_by_corner = { h10: 0, verity: 0, o2: 0 };
  for (const e of ok) for (const k of (e.clock && e.clock.uncorrected) || []) result.uncorrected_by_corner[k]++;

  if (!ok.length) {
    result.error = 'no night produced a hat';
    return result;
  }

  // Aggregate: median sigma per device + bootstrap 95% CI across nights.
  const sigH = ok.map((e) => e.sigma.h10).filter((v) => typeof v === 'number');
  const sigV = ok.map((e) => e.sigma.verity).filter((v) => typeof v === 'number');
  const sigO = ok.map((e) => e.sigma.o2).filter((v) => typeof v === 'number');
  const agg = (vals) => {
    const m = median(vals);
    const [lo, hi] = bootstrapCI(vals);
    return { median: m, ci_lo: lo, ci_hi: hi, n: vals.length };
  };
  result.aggregate = {
    h10: agg(sigH),
    verity: agg(sigV),
    o2: agg(sigO)
  };
  // Mean pairwise correlations across ok nights (descriptive, not fused).
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const rVals = {
    hv: ok.map((e) => e.r.hv).filter((v) => typeof v === 'number'),
    ho: ok.map((e) => e.r.ho).filter((v) => typeof v === 'number'),
    vo: ok.map((e) => e.r.vo).filter((v) => typeof v === 'number')
  };
  result.r_mean = { hv: mean(rVals.hv), ho: mean(rVals.ho), vo: mean(rVals.vo) };
  /* ── A MEAN WITH NO n, AND A TOTAL WITH NO SPAN (report 441 A3) ───────────────────
     `aggregate` already published its own `n`, and these two did not. The n and the span ride new
     fields, so a reader of an older RESULT.json still reads the two numbers it has. */
  result.r_mean_n = { hv: rVals.hv.length, ho: rVals.ho.length, vo: rVals.vo.length };
  result.overlap_s_total = ok.reduce((s, e) => s + (e.overlap_s || 0), 0);
  const okNights = ok.map((e) => e.night).sort();
  const dayMs = (str) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str));
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null;
  };
  const d0 = dayMs(okNights[0]),
    d1 = dayMs(okNights[okNights.length - 1]);
  result.overlap_span = {
    n_nights: ok.length,
    firstNight: okNights[0],
    lastNight: okNights[okNights.length - 1],
    spanDays: d0 === null || d1 === null ? null : Math.round((d1 - d0) / 86400000) + 1,
    spanReason: d0 === null || d1 === null ? 'a scored night is not named YYYY-MM-DD, so this run states no span' : null
  };
  return result;
}

// Selftest: per-night sigmas collected, median/CI correct, gaps excluded.
// Run with --selftest.
async function selftest() {
  let pass = 0,
    fail = 0;
  const ok = (name, cond, detail) => {
    if (cond) {
      pass++;
      console.log(`  ok   ${name}`);
    } else {
      fail++;
      console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    }
  };

  const { tmpdir } = await import('node:os');
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'stitch-test-'));
  const toolDir = join(dir, '3corner');
  mkdirSync(toolDir, { recursive: true });
  const hr = 'Phone timestamp;HR [bpm];\n2026-10-16T23:10:08.000;90\n#GAP:2026-10-17;\n2026-10-18T23:10:08.000;88\n';
  const spo2 = 'Time,Pulse Rate\n2026-10-16 23:10:08,61\n#GAP:2026-10-17,\n2026-10-18 23:10:08,60\n';
  writeFileSync(join(toolDir, 'h.txt'), hr);
  writeFileSync(join(toolDir, 's.csv'), spo2);
  const r1 = parseStitched(join(toolDir, 'h.txt'), 'timestamp', 'HR [bpm]', ';');
  ok('1 gap rows skipped: 2 pairs parsed', r1.pairs.length === 2, `got ${r1.pairs.length}`);
  ok('2 one gap recorded', r1.gaps === 1, `got ${r1.gaps}`);
  ok(
    '3 no zero-fill: gap never leaks as data',
    r1.pairs.every(([, v]) => v !== 0)
  );
  const r2 = parseStitched(join(toolDir, 's.csv'), 'Time', 'Pulse Rate', ',');
  ok('4 CSV gap handling: 2 pairs, 1 gap', r2.pairs.length === 2 && r2.gaps === 1);

  // Per-night aggregation checks: median, bootstrap CI, gap exclusion.
  ok('5 median([3,1,2])=2', median([3, 1, 2]) === 2, `got ${median([3, 1, 2])}`);
  ok('6 median even count=2.5', median([4, 1, 3, 2]) === 2.5, `got ${median([4, 1, 3, 2])}`);
  ok('7 median([]) is null, never zero', median([]) === null);
  const [lo0, hi0] = bootstrapCI([1, 2]);
  ok('8 CI with N<3 is null', lo0 === null && hi0 === null);
  const [lo1, hi1] = bootstrapCI([5, 5, 5, 5, 5]);
  ok('9 degenerate CI collapses to the value', lo1 === 5 && hi1 === 5, `got [${lo1},${hi1}]`);
  const fake = [
    { night: '2026-10-14', status: 'ok', sigma: { h10: 2.0, verity: 3.0, o2: 4.0 } },
    { night: '2026-10-15', status: 'gap' },
    { night: '2026-10-16', status: 'ok', sigma: { h10: 4.0, verity: 5.0, o2: 6.0 } },
    { night: '2026-10-17', status: 'ok', sigma: { h10: 6.0, verity: 7.0, o2: 8.0 } }
  ];
  const okF = fake.filter((e) => e.status === 'ok');
  ok('10 gap nights excluded from aggregation', okF.length === 3, `got ${okF.length}`);
  const medH = median(okF.map((e) => e.sigma.h10));
  ok('11 per-night median h10=4.0', medH === 4.0, `got ${medH}`);

  // The quiet guard reads the nights it is handed, every one of them, and nothing else.
  const { utimesSync } = await import('node:fs');
  const cap = join(dir, 'captures');
  const old = (Date.now() - 2 * QUIET_SEC * 1000) / 1000;
  const listed = ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04'];
  for (const n of [...listed, '2026-11-07']) {
    mkdirSync(join(cap, n), { recursive: true });
    writeFileSync(join(cap, n, 'x.csv'), 'x\n');
    utimesSync(join(cap, n, 'x.csv'), old, old);
  }
  writeFileSync(join(cap, '2026-11-07', 'CLOCK.csv'), 'box log\n');
  ok('12 a fresh box log in a night outside the list does not refuse', captureActive(cap, listed) === false);
  writeFileSync(join(cap, '2026-10-01', 'VERDICT.json'), '{}\n');
  ok('13 a fresh write in the first of four listed nights refuses', captureActive(cap, listed) === true);
  ok('14 an empty list refuses nothing', captureActive(cap, []) === false);

  /* ══ THE VERITY CORNER: DERIVED FROM RAW PPG, OR REFUSED BY NAME ═══════════════════════════════
     The fixture is the shape `tch-firmware-reference.mjs` runs its own realm leg over: 90 s of a
     1.1 Hz three-LED pulse with ambient light, the layout a Polar Sensor Logger `_PPG.txt` carries. */
  const SFS = 135,
    SSECS = 90,
    SHZ = 1.1;
  const ppgRows = ['Phone timestamp;sensor timestamp [ns];channel 0;channel 1;channel 2;ambient'];
  for (let i = 0; i < SFS * SSECS; i++) {
    const t = i / SFS;
    const iso = new Date(Date.UTC(2026, 9, 16, 23, 10, 8) + Math.round(t * 1000)).toISOString().replace('Z', '');
    const beat = Math.sin(2 * Math.PI * SHZ * t) + 0.3 * Math.sin(4 * Math.PI * SHZ * t);
    const v = (g) => Math.round(-300000 + g * 4000 * beat);
    ppgRows.push(`${iso};${(843960926087160899n + BigInt(Math.round(t * 1e9))).toString()};${v(1)};${v(0.9)};${v(1.1)};-614694`);
  }
  const ppgPath = join(toolDir, 'n_PPG.txt');
  writeFileSync(ppgPath, ppgRows.join('\n') + '\n');
  const vHr = parseNightFile(ppgPath, 'timestamp', 'HR', ';');
  const vPulse = parseNightFile(ppgPath, 'timestamp', 'pulse', ';');
  ok('15 CONTROL · the column read this leg replaced fails on the same file, in both spellings — the logged defect', !!vHr.error && !!vPulse.error, `${vHr.error} / ${vPulse.error}`);
  const vTally = {};
  let realm = null,
    realmErr = null;
  try {
    realm = loadRealm('host', 'device');
  } catch (e) {
    realmErr = (e && e.message) || String(e);
  }
  ok('16 the trio realm builds, so the legs below examine the shipped chain', !!realm, realmErr || '');
  const vNew = realm ? verityHrFromPPG(realm, ppgPath, vTally) : { pairs: [], error: realmErr };
  ok('17 the Verity corner is DERIVED from the raw PPG: pairs, no error', !vNew.error && vNew.pairs.length >= 30, vNew.error || `${vNew.pairs.length} pairs`);
  ok(
    '18 the derived pairs are epoch MILLISECONDS, so toPerSecond keys them by the same second',
    vNew.pairs.length > 0 && vNew.pairs.every(([t]) => t > 1e12) && toPerSecond(vNew.pairs).size === vNew.pairs.length,
    `${toPerSecond(vNew.pairs).size} of ${vNew.pairs.length}`
  );
  ok('19 an absent runs sidecar reads as validity UNKNOWN, never "no blanking"', vTally.absent === 1 && !vTally.read, JSON.stringify(vTally));
  const notPpg = join(toolDir, 'nothr_PPG.txt');
  writeFileSync(notPpg, 'Phone timestamp;HR [bpm];\n2026-10-16T23:10:08.000;90\n');
  const vRef = realm ? verityHrFromPPG(realm, notPpg, {}) : { pairs: [], error: 'no realm' };
  ok('20 a column-named file with no optical channel refuses by name and yields no pairs', /names no optical channel/.test(vRef.error || '') && vRef.pairs.length === 0, vRef.error);
  const shortPpg = join(toolDir, 'short_PPG.txt');
  writeFileSync(shortPpg, ppgRows.slice(0, 1 + SFS * 3).join('\n') + '\n');
  const vShort = realm ? verityHrFromPPG(realm, shortPpg, {}) : { pairs: [], error: 'no realm' };
  ok(
    "21 a stream too short to beat-detect quotes the worker's OWN stage, never a bare refusal",
    !!vShort.error && /parsePPG|consensus|buildPPI|beats|clean/.test(vShort.error) && vShort.pairs.length === 0,
    vShort.error
  );
  ok('22 the runs companion follows the <base>_<STREAM>RUNS.txt spelling', runsSidecarPath('/c/n_PPG.txt', 'PPG') === '/c/n_PPGRUNS.txt');
  ok('23 the size bound refuses one byte over it and passes an ordinary night', ppgTooLarge(PPG_MAX_BYTES + 1) === true && ppgTooLarge(statSync(ppgPath).size) === false);

  /* ══ EVERY CORNER ON THE FLOATING WALL-CLOCK AXIS ══════════════════════════════════════════════
     The derived Verity corner floats, so a `Date.parse` column corner sat a whole UTC offset away
     and the three shared no second. These two legs read the same stamp the fixture wrote. */
  const wall = Date.UTC(2026, 9, 16, 23, 10, 8);
  ok('24 a zoneless column stamp parses to floating wall-clock ms, not to the viewer offset', r1.pairs[0][0] === wall, `${r1.pairs[0][0]} vs ${wall}`);
  ok(
    '25 CONTROL · `Date.parse` disagrees with that axis by this box offset, which is the defect',
    Date.parse('2026-10-16T23:10:08.000') - wall === new Date(wall).getTimezoneOffset() * 60000,
    `${Date.parse('2026-10-16T23:10:08.000') - wall} ms`
  );
  ok('26 an O2Ring space-separated stamp lands on the same axis', r2.pairs[0][0] === wall, `${r2.pairs[0][0]} vs ${wall}`);

  /* ══ A REFUSED DAY LEAVES A MARKER, AND IT NEVER INVENTS A RESULT DATE ═════════════════════════
     The guard above exits 3, and the unit calls 3 a success, so this file is the only thing that can
     tell a reader today refused. Every leg below reads the BYTES the runner wrote, never the return
     value alone, because the bytes are what the monitor reads. */
  const mkDir = (name) => {
    const d = join(dir, 'marker', name);
    mkdirSync(d, { recursive: true });
    return d;
  };
  const markerText = (d) => readFileSync(join(d, 'RUN.json'), 'utf8');
  const marker = (d) => JSON.parse(markerText(d));

  const dRef = mkDir('refused');
  writeRunMarker(dRef, '3corner', 'refused', 'a manifest night changed in the last 30 min');
  const mRef = marker(dRef);
  ok('27 a refused run writes a marker naming the outcome and the reason', mRef.outcome === 'refused' && /manifest night changed/.test(mRef.reason || ''), markerText(dRef));
  ok('28 with no RESULT.json beside it, resultAt is null — never this run own date', mRef.resultAt === null, String(mRef.resultAt));
  ok('29 the marker declares its schema and its tool', mRef.schema === 'tepna.stitch-run/1' && mRef.tool === '3corner', markerText(dRef));
  ok('30 the marker is one object and ends in a newline, so a reader can append nothing to it', markerText(dRef).endsWith('}\n'), JSON.stringify(markerText(dRef).slice(-3)));

  const dOld = mkDir('with-a-result');
  writeFileSync(join(dOld, 'RESULT.json'), JSON.stringify({ tool: '3corner', at: '2026-11-03T12:00:00.000Z' }) + '\n');
  writeRunMarker(dOld, '3corner', 'refused', 'the guard refused');
  const mOld = marker(dOld);
  ok('31 a refusal quotes the date of the result it LEFT IN PLACE, so the page can name both', mOld.resultAt === '2026-11-03T12:00:00.000Z' && mOld.at !== mOld.resultAt, markerText(dOld));

  const dBad = mkDir('unparsable-result');
  writeFileSync(join(dBad, 'RESULT.json'), '{ not json\n');
  writeRunMarker(dBad, '3corner', 'refused', 'the guard refused');
  ok('32 a RESULT.json this runner cannot parse leaves resultAt null and raises nothing', marker(dBad).resultAt === null, markerText(dBad));

  const dOk = mkDir('ok');
  writeRunMarker(dOk, '3corner_fused', 'ok', null);
  ok('33 a run that computed carries outcome ok and no reason', marker(dOk).outcome === 'ok' && marker(dOk).reason === null, markerText(dOk));
  const dErr = mkDir('error');
  writeRunMarker(dErr, '3corner', 'error', 'not yet implemented (phase 3)');
  ok('34 an errored run carries the error text as its reason', marker(dErr).outcome === 'error' && /phase 3/.test(marker(dErr).reason || ''), markerText(dErr));
  ok('35 CONTROL · the three outcomes are distinguishable, which is what the old silence was not', new Set([marker(dRef).outcome, marker(dOk).outcome, marker(dErr).outcome]).size === 3);

  /* ══ REPORT 441 A1 · THE THREE STATES OF A CLOCK SKEW ═════════════════════════
     `applyClock` sits at module scope, so these legs call it. A MEASURED zero and an ABSENT sidecar
     entry are exactly the pair the old `!skewSec` branch could not separate. */
  const pairsIn = [
    [1000, 1],
    [2000, 2]
  ];
  const clkAbsent = applyClock(pairsIn, null);
  const clkZero = applyClock(pairsIn, 0);
  const clkReal = applyClock(pairsIn, 3);
  const clkBad = applyClock(pairsIn, '+3.2');
  ok(
    '40 an absent offset leaves the pairs alone AND names the absence, rather than reading as a zero',
    clkAbsent.corrected === false && clkAbsent.skewSec === null && clkAbsent.pairs === pairsIn && /holds no clock offset/.test(clkAbsent.reason || ''),
    JSON.stringify(clkAbsent.reason)
  );
  ok(
    '41 a MEASURED zero is a correction, not an absence — the one distinction the old branch lost',
    clkZero.corrected === true && clkZero.skewSec === 0 && clkZero.reason === null,
    JSON.stringify(clkZero)
  );
  ok('42 a real skew shifts every pair by its own milliseconds', clkReal.corrected === true && clkReal.pairs[0][0] === -2000 && clkReal.pairs[1][0] === -1000, JSON.stringify(clkReal.pairs));
  ok(
    '43 an unusable offset yields no pairs, so no night runs on a value this tool cannot apply',
    clkBad.pairs === null && /not a finite number/.test(clkBad.reason || ''),
    JSON.stringify(clkBad.reason)
  );
  ok(
    '44 CONTROL · the three states are distinguishable, which is what the old single branch was not',
    new Set([`${clkAbsent.corrected}/${clkAbsent.pairs === null}`, `${clkZero.corrected}/${clkZero.pairs === null}`, `${clkBad.corrected}/${clkBad.pairs === null}`]).size === 3
  );

  /* ══ THE REFUSAL PATH, RUN AS A CHILD ══════════════════════════════════════════════════════════
     🔴 THE LEGS ABOVE CALL `writeRunMarker` DIRECTLY, SO NONE OF THEM CAN SEE ITS CALL SITES. A
     refusal exits the process, so the only way to read what the REFUSAL PATH writes is to run the
     runner. These two legs do that, and they are the ones a deleted call reds. */
  const { execFileSync } = await import('node:child_process');
  const SELF = fileURLToPath(import.meta.url);
  const childRun = (sd, cd) => {
    try {
      execFileSync(process.execPath, [SELF, '3corner', '--stitched-dir', sd, '--captures-dir', cd], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      });
      return { status: 0 };
    } catch (e) {
      return { status: e.status, stderr: String(e.stderr || '') };
    }
  };

  const sdRef = join(dir, 'child-refused', 'stitched');
  const cdRef = join(dir, 'child-refused', 'captures');
  mkdirSync(join(sdRef, '3corner'), { recursive: true });
  mkdirSync(join(cdRef, '2026-10-01'), { recursive: true });
  writeFileSync(join(sdRef, '3corner', 'MANIFEST.json'), JSON.stringify({ nights: ['2026-10-01'] }) + '\n');
  writeFileSync(join(cdRef, '2026-10-01', 'x.csv'), 'written just now\n');
  const cRef = childRun(sdRef, cdRef);
  ok('36 the REFUSAL PATH exits 3 and leaves the marker on disk', cRef.status === 3 && existsSync(join(sdRef, '3corner', 'RUN.json')), `exit ${cRef.status}`);
  ok(
    '37 that marker names the refusal, so a reader of the directory alone can tell today refused',
    existsSync(join(sdRef, '3corner', 'RUN.json')) && JSON.parse(readFileSync(join(sdRef, '3corner', 'RUN.json'), 'utf8')).outcome === 'refused'
  );

  const sdNoMan = join(dir, 'child-nomanifest', 'stitched');
  const cdNoMan = join(dir, 'child-nomanifest', 'captures');
  mkdirSync(join(sdNoMan, '3corner'), { recursive: true });
  mkdirSync(cdNoMan, { recursive: true });
  const cNo = childRun(sdNoMan, cdNoMan);
  ok('38 CONTROL · no MANIFEST.json exits 2 and writes NO marker, because systemd reports that exit', cNo.status === 2 && !existsSync(join(sdNoMan, '3corner', 'RUN.json')), `exit ${cNo.status}`);

  const idSelf = gitCommit();
  const idNowhere = gitCommit(dir);
  const namesItself = idSelf.commit === null ? typeof idSelf.commitReason === 'string' && idSelf.commitReason.length > 0 : /^[0-9a-f]{7,40}$/.test(idSelf.commit);
  const saysWhyNot = idNowhere.commit === null && typeof idNowhere.commitReason === 'string' && idNowhere.commitReason.length > 0;
  ok('39 the commit is read from the TOOL directory, and a null one carries its reason', namesItself && saysWhyNot, `self ${JSON.stringify(idSelf)} / outside ${JSON.stringify(idNowhere)}`);

  /* ══ REPORT 441 A1 · WHAT `n_gaps` DID NOT SAY, RUN AS A CHILD ════════════════════
     Two nights refuse for two different reasons. The old `n_gaps` reported the count 2 and no word
     about either reason, so the per-status map is what these legs read. The files are backdated past
     the quiet window, or `captureActive` refuses before the night loop ever runs. */
  const sdG = join(dir, 'child-gaps', 'stitched');
  const cdG = join(dir, 'child-gaps', 'captures');
  mkdirSync(join(sdG, '3corner'), { recursive: true });
  writeFileSync(
    join(sdG, '3corner', 'MANIFEST.json'),
    JSON.stringify({
      nights: ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05'],
      inputs: { 'Polar_H10_*_HR.txt': {}, 'Polar_VeritySense_*_PPG.txt': {}, 'O2Ring-S_*_SPO2.csv': {} }
    }) + '\n'
  );
  const gapFiles = [
    ['2026-10-01', 'unrelated.txt', 'x\n'],
    ['2026-10-02', 'Polar_H10_x_HR.txt', 'Phone timestamp;no such column;\n'],
    ['2026-10-02', 'Polar_VeritySense_x_PPG.txt', 'Phone timestamp;channel 0;\n'],
    ['2026-10-02', 'O2Ring-S_x_SPO2.csv', 'Time,Pulse Rate\n2026-10-02 23:10:08,61\n'],
    // Tern #20540 F3: night 3 has one HR file with a header and one with nothing. Night 4 has a malformed
    // O2 file beside an HR file with no row. Night 5 has the two kinds in one corner.
    ['2026-10-03', 'Polar_H10_x_HR.txt', 'Phone timestamp;HR [bpm];\n'],
    ['2026-10-03', 'Polar_H10_y_HR.txt', ''],
    ['2026-10-03', 'Polar_VeritySense_x_PPG.txt', 'Phone timestamp;channel 0;\n'],
    ['2026-10-03', 'O2Ring-S_x_SPO2.csv', 'Time,Pulse Rate\n2026-10-03 23:10:08,61\n'],
    ['2026-10-04', 'Polar_H10_x_HR.txt', 'Phone timestamp;HR [bpm];\n'],
    ['2026-10-04', 'Polar_VeritySense_x_PPG.txt', 'Phone timestamp;channel 0;\n'],
    ['2026-10-04', 'O2Ring-S_x_SPO2.csv', 'Time,no such column\n2026-10-04 23:10:08,61\n'],
    ['2026-10-05', 'Polar_H10_x_HR.txt', 'Phone timestamp;HR [bpm];\n'],
    ['2026-10-05', 'Polar_H10_y_HR.txt', 'Phone timestamp;no such column;\n'],
    ['2026-10-05', 'Polar_VeritySense_x_PPG.txt', 'Phone timestamp;channel 0;\n'],
    ['2026-10-05', 'O2Ring-S_x_SPO2.csv', 'Time,Pulse Rate\n2026-10-05 23:10:08,61\n']
  ];
  const staleSec = Date.now() / 1000 - QUIET_SEC * 4;
  for (const [nd, f, text] of gapFiles) {
    mkdirSync(join(cdG, nd), { recursive: true });
    writeFileSync(join(cdG, nd, f), text);
    utimesSync(join(cdG, nd, f), staleSec, staleSec);
  }
  const cG = childRun(sdG, cdG);
  let rG = null;
  try {
    rG = JSON.parse(readFileSync(join(sdG, '3corner', 'RESULT.json'), 'utf8'));
  } catch {
    /* judged below */
  }
  ok('45 ANTI-VACUITY · the gap child ran and wrote a result, so the legs below read a real run', !!rG, `exit ${cG.status}`);
  ok(
    '46 every refusal reason is counted by name, beside the one word `n_gaps` folded them into',
    !!(rG && rG.n_gaps === 5 && rG.gaps_by_status && rG.gaps_by_status.gap === 1 && rG.gaps_by_status['parse-error'] === 3 && rG.gaps_by_status['no-rows'] === 1),
    JSON.stringify(rG && rG.gaps_by_status)
  );
  const statusOf = (night) => ((rG && rG.nights) || []).filter((e) => e.night === night).map((e) => `${e.status}: ${e.error}`)[0];
  ok('64 a corner whose files hold no row reads `no-rows`, not `parse-error`', /^no-rows: (no rows; empty|empty; no rows)$/.test(statusOf('2026-10-03')), statusOf('2026-10-03'));
  ok('67 one malformed file in a corner is enough for `parse-error`', /^parse-error: /.test(statusOf('2026-10-05')), statusOf('2026-10-05'));
  ok('65 a malformed corner names the night, beside a corner with no row', /^parse-error: columns not found/.test(statusOf('2026-10-04')), statusOf('2026-10-04'));
  ok(
    '47 CONTROL · the per-reason counts sum to `n_gaps`, so no reason hides inside the word',
    !!(rG && rG.n_gaps === Object.values(rG.gaps_by_status || {}).reduce((a, b) => a + b, 0)),
    JSON.stringify(rG && rG.n_gaps)
  );

  /* ══ EVERY FILE OF A NIGHT (Lark #20013 L1) ═══════════════════════════════════════════════════
     A real child run over one night of two connections, 10 minutes apart, 90 s each. The first HR file
     starts with a `#` line, and one more HR file holds only its header. The names sort by identity
     against the clock: `B` starts first. They have the 14 digits that `writers.capture_filename` writes,
     and the middle HR file has the split stamp of Polar Sensor Logger. */
  const sdM = join(dir, 'child-files', 'stitched');
  const cdM = join(dir, 'child-files', 'captures');
  const ndM = join(cdM, '2026-10-16');
  mkdirSync(join(sdM, '3corner'), { recursive: true });
  mkdirSync(ndM, { recursive: true });
  const pats = { hr: 'Polar_H10_*_HR.txt', ppg: 'Polar_VeritySense_*_PPG.txt', o2: 'Wellue_O2Ring-S_*_SPO2.csv' };
  writeFileSync(
    join(sdM, '3corner', 'MANIFEST.json'),
    JSON.stringify({ nights: ['2026-10-16', '2026-10-17', '2026-10-18', '2026-10-19', '2026-10-20'], inputs: { [pats.hr]: {}, [pats.ppg]: {}, [pats.o2]: {} } }) + '\n'
  );
  const secRows = (min, row) => Array.from({ length: SSECS }, (_, i) => row(new Date(Date.UTC(2026, 9, 16, 23, min, 8 + i)).toISOString().slice(0, 19), i)).join('\n');
  const hrRow = (iso, i) => `${iso}.000;${66 + (i % 3)}`;
  const o2Row = (iso, i) => `${iso.replace('T', ' ')},${66 + (i % 2)}`;
  const later = (min) => ppgRows.map((l, i) => (i ? l.replace('T23:10:', `T23:${min}:`).replace('T23:11:', `T23:${min + 1}:`) : l)).join('\n') + '\n';
  const nightFiles = {
    'Polar_H10_B_20261016231008_HR.txt': `# timebase=device-crystal\nPhone timestamp;HR [bpm];\n${secRows(10, hrRow)}\n`,
    'Polar_H10_A_20261016_231500_HR.txt': 'Phone timestamp;HR [bpm];\n',
    'Polar_H10_A_20261016232008_HR.txt': `Phone timestamp;HR [bpm];\n${secRows(20, hrRow)}\n`,
    'Polar_VeritySense_x_20261016231008_PPG.txt': later(10),
    'Polar_VeritySense_x_20261016232008_PPG.txt': later(20),
    'Wellue_O2Ring-S_x_20261016231008_SPO2.csv': `Time,Pulse Rate\n${secRows(10, o2Row)}\n`,
    'Wellue_O2Ring-S_x_20261016232008_SPO2.csv': `Time,Pulse Rate\n${secRows(20, o2Row)}\n`
  };
  for (const [f, text] of Object.entries(nightFiles)) {
    writeFileSync(join(ndM, f), text);
    utimesSync(join(ndM, f), staleSec, staleSec);
  }
  /* The second night holds the same files and one more HR file, which repeats 30 s of the first with
     another pulse. */
  const ndS = join(cdM, '2026-10-17');
  mkdirSync(ndS, { recursive: true });
  const twin = secRows(10, (iso) => `${iso}.000;180`)
    .split('\n')
    .slice(20, 50)
    .join('\n');
  for (const [f, text] of [...Object.entries(nightFiles), ['Polar_H10_C_20261016231028_HR.txt', `Phone timestamp;HR [bpm];\n${twin}\n`]]) {
    writeFileSync(join(ndS, f), text);
    utimesSync(join(ndS, f), staleSec, staleSec);
  }
  /* Three nights of one connection. In the first the HR file is there twice, in the second the PPG file is.
     The third is the first with an O2 file that holds only its header. */
  const oneConnection = Object.entries(nightFiles).filter(([f]) => f.includes('231008'));
  const copyOf = (part) => oneConnection.filter(([f]) => f.includes(part)).map(([f, text]) => [f.replace('231008', '231009'), text]);
  const noO2Row = oneConnection.map(([f, text]) => [f, f.includes('SPO2') ? 'Time,Pulse Rate\n' : text]);
  for (const [night, files] of [
    ['2026-10-18', [...oneConnection, ...copyOf('_HR.txt')]],
    ['2026-10-19', [...oneConnection, ...copyOf('_PPG.txt')]],
    ['2026-10-20', [...noO2Row, ...copyOf('_HR.txt')]]
  ]) {
    mkdirSync(join(cdM, night), { recursive: true });
    for (const [f, text] of files) {
      writeFileSync(join(cdM, night, f), text);
      utimesSync(join(cdM, night, f), staleSec, staleSec);
    }
  }
  const names = (l) => l.map((p) => p.slice(ndM.length + 1));
  ok(
    '54 a night gives EVERY matching file, in start order and not in identity order',
    JSON.stringify(names(findNightInputs(ndM, pats.hr))) === JSON.stringify(['Polar_H10_B_20261016231008_HR.txt', 'Polar_H10_A_20261016_231500_HR.txt', 'Polar_H10_A_20261016232008_HR.txt']),
    JSON.stringify(names(findNightInputs(ndM, pats.hr)))
  );
  ok('55 an absent night directory gives no file', findNightInputs(join(cdM, 'nope'), pats.hr).length === 0);
  const cM = childRun(sdM, cdM);
  let rM = null;
  try {
    rM = JSON.parse(readFileSync(join(sdM, '3corner', 'RESULT.json'), 'utf8'));
  } catch {
    /* judged below */
  }
  const eM = rM && rM.nights && rM.nights[0];
  ok('56 the night of two connections is scored, past the `#` line', !!(eM && eM.status === 'ok'), `exit ${cM.status} ${JSON.stringify(eM)}`);
  ok('57 the scored overlap is longer than one connection, so both were read', !!(eM && eM.overlap_s > SSECS), JSON.stringify(eM && eM.overlap_s));
  ok(
    '58 the entry counts the files, names the lost one with its reason, and the run counts the night',
    !!(eM && eM.files && eM.files.h10.found === 3 && eM.files.h10.read === 2 && eM.files.verity.read === 2 && eM.files.o2.read === 2) &&
      JSON.stringify(eM.files.h10.lost) === JSON.stringify([{ file: 'Polar_H10_A_20261016_231500_HR.txt', reason: 'no rows' }]) &&
      rM.n_nights_with_lost_files === 2,
    JSON.stringify(eM && eM.files)
  );
  const eS = rM && rM.nights && rM.nights[1];
  ok(
    '66 a night with two HR files over 30 s is scored without those seconds, and the run counts it',
    !!(eS && eS.status === 'ok' && eS.files.h10.shared_s === 30 && eS.overlap_s < eM.overlap_s && eS.overlap_s >= eM.overlap_s - 30) && rM.n_nights_with_overlaps === 1,
    JSON.stringify(eS && [eS.status, eS.files.h10, eS.overlap_s, eM.overlap_s, rM.n_nights_with_overlaps])
  );
  const nightM = (night) => ((rM && rM.nights) || []).find((e) => e.night === night) || {};
  const isShared = (e, corner) => e.status === 'shared-seconds' && e.error === ALL_SHARED && e.files[corner].read === 2 && e.files[corner].shared_s > 0;
  ok('68 a night with each HR second in two files names the files, not the clock', isShared(nightM('2026-10-18'), 'h10'), JSON.stringify(nightM('2026-10-18')));
  ok('69 a night with each Verity second in two files does so too', isShared(nightM('2026-10-19'), 'verity'), JSON.stringify(nightM('2026-10-19')));
  ok('70 a corner with no row names the night, beside a corner with no second left', nightM('2026-10-20').status === 'no-rows', JSON.stringify(nightM('2026-10-20')));
  ok('71 the run counts the two nights by that name', !!(rM && rM.gaps_by_status['shared-seconds'] === 2 && rM.gaps_by_status['no-overlap'] === 0), JSON.stringify(rM && rM.gaps_by_status));
  const byFile = {
    a: [
      [1000, 1],
      [9000, 1]
    ],
    b: [[9000, 1]],
    c: [[5000, 1]],
    d: [],
    e: [[6000, 1]]
  };
  const corner = readCorner(['/n/a', '/n/b', '/n/c', '/n/d', '/n/e'], (p) => ({ pairs: byFile[p.slice(3)] }));
  ok('59 a file that starts in or before the last second of an earlier one is named', JSON.stringify(corner.files.overlaps) === '["b","c","e"]' && corner.error === null, JSON.stringify(corner.files));
  ok(
    '61 a second that two files hold is absent and counted, and each other second stays',
    JSON.stringify(corner.pairs) === '[[1000,1],[5000,1],[6000,1]]' && corner.files.shared_s === 1,
    JSON.stringify(corner)
  );
  const next = readCorner(['/n/a', '/n/f'], (p) => ({ pairs: p === '/n/f' ? [[10000, 1]] : byFile.a }));
  ok('62 CONTROL · a file that starts in the next second is no overlap and loses nothing', next.files.overlaps.length === 0 && next.files.shared_s === 0 && next.pairs.length === 3);
  const oneFile = readCorner(['/n/g'], () => ({
    pairs: [
      [1000, 1],
      [1500, 3]
    ]
  }));
  ok('63 CONTROL · two values of one file in one second stay', oneFile.pairs.length === 2 && oneFile.files.shared_s === 0);
  const allLost = readCorner(['/n/a', '/n/b'], () => ({ pairs: [], error: 'unreadable' }));
  ok('60 a corner refuses when each file is lost, and says the reason once', allLost.error === 'unreadable' && allLost.files.read === 0 && allLost.files.lost.length === 2);

  /* ══ REPORT 441 A3 · TWO FIELDS NO LEG HERE CAN REACH ══════════════════════════
     `r_mean_n` and `overlap_span` sit past the `no night produced a hat` return, so only a night with
     a real Verity derivation reaches them, and this file carries no PPG corpus. The anchors are
     ASSEMBLED FROM FRAGMENTS, because a literal would match this leg's own text first. */
  const srcSelf = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  const at = (...frag) => srcSelf.indexOf(frag.join(''));
  ok('48 the mean publishes its own n beside it, after the mean itself', at('result.r_mean', '_n = {') > at('result.r_mean', ' = { hv:') && at('result.r_mean', ' = { hv:') > 0);
  ok(
    '49 the total publishes the span it covers, and an unparseable night name gives a reason instead',
    at('result.overlap', '_span = {') > at('result.overlap', '_s_total =') && at('span', 'Reason:') > at('result.overlap', '_span = {')
  );

  /* THREE MORE THE SAME READ GOVERNS. `skewFor` is an inner closure, and `entry.clock` plus the
     enriched no-overlap error need a night whose Verity derivation SUCCEEDED, which no fixture here
     carries. Each anchor reds when its line goes. */
  ok(
    '50 the device key alone decides the match, and the `typeof` skip that hid an unusable value is gone',
    at('if (typeof skew !==', " 'number') continue;") < 0 && at('if (frags.some((f) => low.inclu', 'des(f))) return skew;') > 0
  );
  ok('51 a scored night records the corners that ran uncorrected', at('uncorrected: corners.filter((k) => !arms[k].co', 'rrected),') > 0);
  ok('52 a no-overlap error names those corners, because an absent correction can be its cause', at('uncorrected axis: ${entry.clock.unco', 'rrected.join') > 0);

  /* 53 reads the real child again: a declared reason the run met no night for must publish a zero,
     because an absent key reads as a reason nobody considered. */
  ok(
    '53 every declared refusal reason carries a count, zero included',
    !!(rG && rG.gaps_by_status && GAP_STATUSES.every((k) => Number.isInteger(rG.gaps_by_status[k])) && rG.gaps_by_status['no-overlap'] === 0),
    JSON.stringify(rG && rG.gaps_by_status)
  );

  console.log(fail === 0 ? `\n  all ${pass} selftests passed` : `\n  ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

/* THE COMMIT IS THIS TOOL'S CODE IDENTITY, so it is read from the tool's OWN directory. The daemon
   runs this file with the stitched tree as its cwd, where a bare `rev-parse` either names another
   checkout's HEAD or throws — and the throw used to leave `commit: null` with nothing beside it, which
   the verdict contract refuses. A null commit now carries the reason it is null. */
function gitCommit(dir = ROOT) {
  try {
    const { execFileSync } = require('child_process');
    const sha = execFileSync('git', ['-C', dir, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim();
    return sha ? { commit: sha, commitReason: undefined } : { commit: null, commitReason: 'git named no HEAD for the tool directory' };
  } catch (e) {
    return { commit: null, commitReason: `git would not read the tool directory: ${String((e && e.code) || (e && e.message) || e).slice(0, 80)}` };
  }
}

function utcNow() {
  return new Date().toISOString().replace(/.d+Z$/, 'Z');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.selftest) {
    selftest();
    return;
  }
  if (args.verdictSample) {
    console.log(
      JSON.stringify(
        {
          schema: 'tepna.verdict/1',
          gate: 'stitch-31d-run',
          status: 'PASS',
          population: { checked: 6, eligible: 6, excluded: 0 },
          criterion: { name: 'per-night TCH aggregation', threshold: 6, unit: 'tools', direction: 'eq' },
          result: { model: 'per-night-then-aggregate' },
          evidence: ['tools/stitch-31d-run.mjs'],
          producedBy: { tool: 'tools/stitch-31d-run.mjs', ...gitCommit() },
          at: utcNow(),
          scope: 'internal'
        },
        null,
        2
      )
    );
    return;
  }
  const toolDir = join(args.stitchedDir, args.tool);
  const manifestPath = join(toolDir, 'MANIFEST.json');
  const sidecarsPath = join(toolDir, 'SIDECARS.json');

  const popBefore = snapshotNights(args.capturesDir);
  if (!existsSync(manifestPath)) {
    console.error(`no MANIFEST.json at ${manifestPath}; run the stitcher first`);
    process.exit(2);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (!args.force && captureActive(args.capturesDir, manifest.nights || [])) {
    const why = 'a manifest night changed in the last 30 min (a re-judge or an archive)';
    console.error(`${why}; refusing. Use --force to override.`);
    writeRunMarker(toolDir, args.tool, 'refused', why);
    process.exit(3);
  }
  const sidecars = existsSync(sidecarsPath) ? JSON.parse(readFileSync(sidecarsPath, 'utf8')) : { sidecars: {} };

  let result;
  if (args.tool === '3corner' || args.tool === '3corner_fused') {
    result = run3CornerPerNight(toolDir, manifest, sidecars, args.capturesDir);
    if (args.tool === '3corner_fused') result.tool = '3corner_fused';
  } else {
    // PAT legs: not yet implemented; when built they use the same per-night
    // model (compute per night where co-location holds, aggregate across).
    result = { tool: args.tool, at: new Date().toISOString(), error: 'not yet implemented (phase 3)' };
  }

  /* THE NIGHT POPULATION UNDER THE CAPTURES ROOT, beside the manifest's own count. The scored set is
     the manifest's nights; the captures tree is a different population, and the run published its
     aggregate without ever saying how the two compared. The status labels MOVEMENT across the run. */
  const population = populationVerdict(popBefore, snapshotNights(args.capturesDir), {
    tool: 'tools/stitch-31d-run.mjs',
    evidence: ['tools/stitch-31d-run.mjs']
  });
  console.log(
    `population: ${popBefore.n} night(s) under the captures root \u00b7 ${(manifest.nights || []).length} in the manifest \u00b7 ${result.n_nights ?? 'null'} aggregated \u00b7 movement ${population.status}` +
      (population.reason ? ` \u2014 ${population.reason}` : '')
  );
  const populationRule = ruleLine(population);
  if (populationRule) console.log(populationRule);
  const vline = validityLine(result.validity);
  if (vline) console.log(vline);
  console.log('POPULATION ' + JSON.stringify(population));

  const outPath = join(toolDir, 'RESULT.json');
  writeFileSync(outPath, JSON.stringify(result, null, 2) + '\n');
  /* The per-night model never set `n` or `overlap_s`, and no run had ever reached this line: the
     Verity leg refused every night, so the success branch printed two `undefined`s unseen. */
  console.log(
    `wrote ${outPath}: ${result.error ? 'ERROR: ' + result.error : `nights=${result.n_nights} gaps=${result.n_gaps} overlap_s=${result.overlap_s_total} span=${result.overlap_span.firstNight}…${result.overlap_span.lastNight} (${result.overlap_span.spanDays ?? result.overlap_span.spanReason}) uncorrected_axis=${result.n_uncorrected_axis}`}`
  );
  writeRunMarker(toolDir, args.tool, result.error ? 'error' : 'ok', result.error || null);
  process.exit(result.error ? 1 : 0);
}

main();
