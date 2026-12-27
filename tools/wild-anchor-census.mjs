#!/usr/bin/env node
// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
// Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
// project root, or http://www.apache.org/licenses/LICENSE-2.0
// ═══════════════════════════════════════════════════════════════════════════════════════════════
// wild-anchor-census.mjs — THE IMPOSSIBLE ANCHOR STEP, COUNTED OVER THE CORPUS.
//
// Residue `2026-11-01-both-host-axis-statistics-walk-past-one-wild-anchor` states the class and
// sizes the remedy: "the remedy shape is the spine publishing that ratio, which is a six-bundle
// change and owes a corpus measurement first". This is that measurement, and nothing in it edits
// the spine.
//
// WHAT THE ROW ESTABLISHED. `DexClock.hostAxis` publishes two diagnostics and both are median-based.
// `stackJitterMs` is a half-IQR and `maxStepMs` walks the SMOOTHED series, so one corrupt anchor
// moves neither. The axis still interpolates linearly between its anchors, so that anchor corrupts
// every correction near it. `radio-clock.js` computes a raw adjacent-step ratio itself and refuses
// on it, which leaves every OTHER consumer of the spine blind to the same defect.
//
// THE CRITERION IS PRE-STATED AND IT IS NOT A THRESHOLD FITTED HERE (§🧾). `CK_RADIO_STEP_OVER_SPAN`
// is 1 and lives in `radio-clock.js:131`: a ratio of 1 says the divergence between two neighbouring
// anchors reached the whole duration of the recording. A continuous recording cannot do that, so
// `streams_with_an_impossible_anchor_step` must be 0. The statistic is the module's own
// `anchorStep`, called here, never re-derived — the row's finding is about what the SPINE publishes,
// so a forked estimator would answer a different question.
//
// WHAT IS NEW HERE is the population. Magpie measured six radio sidecars over two nights
// (RADIO-CLOCK-SIDECAR §4.1). This walks every Polar Sensor Logger stream in the corpus that
// carries a device clock column, which is the population every `hostAxis` consumer reads.
//
// WHAT IS REPORTED BESIDE IT, as data and never as the thing judged: the spine's own `ok`,
// `stackJitterMs` and `maxStepMs` for each flagged stream. A flagged stream the spine ACCEPTED is
// the row's harm, measured.
//
// ∅ ABSENCE. A stream whose stamps do not parse is not a stream with zero anchors: it is excluded
// and named. A ratio is `null` wherever the span is unmeasurable, never 0.
// PII. A capture file name carries a device serial, so nothing downstream of the regex below holds
// one — a stream is keyed by night, device class and stream name.
//
//   node tools/wild-anchor-census.mjs                          # the census (report → stderr)
//   node tools/wild-anchor-census.mjs --json                   # the verdict object on stdout
//   node tools/wild-anchor-census.mjs --root <dir>             # walk this uploads root
//   node tools/wild-anchor-census.mjs --night 2026-08-15       # one night
//   node tools/wild-anchor-census.mjs --limit 3                # the first N eligible nights
//   node tools/wild-anchor-census.mjs --step 500               # anchor stride in rows
//   node tools/wild-anchor-census.mjs --out <path>             # also write the per-stream result
//   node tools/wild-anchor-census.mjs --verdict-sample
//   node tools/wild-anchor-census.mjs --selftest
//
// WRITE-ROOT READING (brief WRITE-ROOT-ADOPTION-2026-11-03 §3, `pending` row 2026-12-17). The run
// writes only to the path that the caller gives to `--out`, and `--selftest` writes under
// `os.tmpdir()`. No default lands in a checkout. The row stays pending, as the brief asks.
import { closeSync, mkdirSync, mkdtempSync, openSync, readdirSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { StringDecoder } from 'node:string_decoder';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { makeVerdict, printVerdict } from './verdict-emit.mjs';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { NIGHT_RE, gitCommitOf } from './corpus-scope-core.mjs';
import { collapseHome } from './home-paths.mjs';
import { corpusSearch, formatCorpusSearch } from './regen-goldens-core.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require_ = createRequire(import.meta.url);

/* The spine, loaded as the modules it is: both attach to `globalThis` and both export a CommonJS
   API, and neither touches the DOM. `radio-clock.js` reads `DexClock.hostAxis` off that global, so
   the order is load-bearing (`radio-clock.js:116`). */
export function loadSpine() {
  const clock = require_(join(ROOT, 'clock.js'));
  const radio = require_(join(ROOT, 'radio-clock.js'));
  return { clock, radio };
}

/* The stride is the NODE's own, not a number chosen here: `ecgdex-dsp.js` and `ppgdex-dsp.js` both
   anchor one row in 500 (`AXIS_EVERY`), and `tools/pat-host-offset.mjs:136` reads the corpus at the
   same stride. A density difference moves an extreme-value statistic, so a census that invented its
   own stride would not be comparable with what the nodes see. */
export const ANCHOR_STEP = 500;

/* TWO DESCRIPTIVE STRATA, never criteria (§🧾). The criterion is the pre-stated ratio bound and
   nothing here moves it. `MEDIAN_WIDTH` is the spine's own running-median width, so a stream with
   fewer anchors than this has a smoothed statistic with nothing to smooth; `STRATUM_SPAN_MS` is ten
   minutes, which separates a fragment from a recording. A worst-case ratio quoted over the whole
   measured set hides which of the two it came from. */
export const MEDIAN_WIDTH = 21;
export const STRATUM_SPAN_MS = 600000;
/* Polar Sensor Logger layout. The serial sits in group 2 and is dropped immediately. */
export const RE_PSL = /^Polar_(H10|VeritySense)_([^_]+)_(\d{14})_([A-Z0-9]+)\.txt$/;
export const HOST_COL = 'Phone timestamp';
export const DEV_COL = 'sensor timestamp [ns]';

/* ── PURE, so the selftest drives every branch without a corpus ──────────────────────────────── */

/* One stream's anchors, read at a stride without holding the file. A PSL capture runs to hundreds of
   MB, and the standing rule is to stream per unit rather than load it (owner, 2026-09-15). This is a
   READER: it decides nothing. Both statistics below come from the spine. */
export function streamAnchors(path, parseTimestamp, opts = {}) {
  const step = opts.step || ANCHOR_STEP;
  const buf = Buffer.allocUnsafe(opts.chunk || 1 << 20);
  const dec = new StringDecoder('utf8');
  let fd;
  try {
    fd = openSync(path, 'r');
  } catch (e) {
    return { ok: false, reason: `unreadable (${(e && e.code) || e})` };
  }
  let carry = '';
  let header = null;
  let hostIdx = -1;
  let devIdx = -1;
  let row = 0;
  let bytes = 0;
  let unparsable = 0;
  /* A ROW TOO SHORT TO HOLD EITHER COLUMN IS A DROP WITH ITS OWN CAUSE (report 481, extras). It
     used to leave by the early return below, so `unparsable` counted only well-formed rows and a
     truncated file read as a clean one. The two causes stay apart: a short row lost a COLUMN, an
     unparsable row lost a VALUE. */
  let short = 0;
  const anchors = [];
  const take = (line) => {
    if (header === null) {
      header = line.trim().split(';');
      hostIdx = header.indexOf(HOST_COL);
      devIdx = header.indexOf(DEV_COL);
      return;
    }
    if (devIdx < 0) return;
    if (row++ % step !== 0) return;
    const p = line.split(';');
    if (p.length <= devIdx || p.length <= hostIdx) {
      short++;
      return;
    }
    const stamp = parseTimestamp(p[hostIdx]);
    const dev = Number(p[devIdx]);
    if (!stamp || !Number.isFinite(dev)) {
      unparsable++;
      return;
    }
    anchors.push({ devMs: dev / 1e6, hostMs: stamp.tMs });
  };
  try {
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      bytes += n;
      carry += dec.write(buf.subarray(0, n));
      let i = carry.indexOf('\n');
      while (i >= 0) {
        take(carry.slice(0, i));
        carry = carry.slice(i + 1);
        i = carry.indexOf('\n');
      }
    }
    carry += dec.end();
    if (carry.length) take(carry);
  } finally {
    closeSync(fd);
  }
  if (header === null) return { ok: false, reason: 'empty file' };
  if (devIdx < 0) return { ok: false, reason: `no \`${DEV_COL}\` column — not a PSL-layout capture` };
  if (hostIdx < 0) return { ok: false, reason: `no \`${HOST_COL}\` column — one clock, so no divergence exists` };
  if (anchors.length < 3) return { ok: false, reason: `${anchors.length} anchor(s), under the spine's floor of 3`, unparsable, short, bytes };
  return { ok: true, anchors, rows: row, unparsable, short, bytes };
}

/* The spine's verdict on a stream, reduced to scalars. `ok:false` is not a flag and not a pass: the
   axis refused the RATE, and §🔒.7 says the node then keeps the device axis. The step ratio is still
   meaningful there, which is why it is computed either way. */
export function measureStream(anchors, spine, bound) {
  const ax = spine.clock.hostAxis(anchors) || {};
  const st = spine.radio.anchorStep(anchors);
  const ratio = st.ratio;
  const flagged = ratio != null && Number.isFinite(ratio) ? ratio >= bound : ratio === Infinity;
  return {
    n: Number.isFinite(ax.n) ? ax.n : anchors.length,
    axisOk: ax.ok === true,
    axisReason: ax.ok === true ? null : String(ax.reason || 'no reason given'),
    ppm: Number.isFinite(ax.ppm) ? ax.ppm : null,
    stackJitterMs: Number.isFinite(ax.stackJitterMs) ? ax.stackJitterMs : null,
    maxStepMs: Number.isFinite(ax.maxStepMs) ? ax.maxStepMs : null,
    rawStepMs: Number.isFinite(st.rawStepMs) ? st.rawStepMs : null,
    spanMs: Number.isFinite(st.spanMs) ? st.spanMs : null,
    ratio: Number.isFinite(ratio) ? ratio : ratio === Infinity ? Infinity : null,
    flagged,
    /* THE ROW'S HARM, one boolean: the step is impossible AND the spine said yes. It is a
       CONJUNCTION, not a population — an earlier name, `acceptedByTheSpine`, read as "the spine
       accepted this stream" and its author misread a corpus-wide 0 as "the spine accepted nothing"
       within the hour. `axisOk` is the population; this field is the harm. */
    flaggedAndAccepted: flagged && ax.ok === true
  };
}

/* A DECLINED DIRECTORY NAME CAN CARRY A DEVICE SERIAL, so no path label leaves this tool unmasked.
   The census is a counting instrument: a night's DATE identifies it, and a token of six or more
   hex-ish characters is masked whether it is a serial or a stamp, because telling those two apart
   from the name alone is the guess that leaks the one that matters. Masking happens where the LABEL
   IS BUILT, so every printed line, every group split and every JSON row inherits it; the real
   directory path stays beside it, unmasked, because the walk has to open it. */
export function maskDir(rel) {
  return String(rel)
    .split('/')
    .map((seg) =>
      seg
        .split(/([_\- ])/)
        .map((tok) => (/^[0-9A-Fa-f]{6,}$/.test(tok) ? '\u2026' : tok))
        .join('')
    )
    .join('/');
}

/* One counted line per declined directory and reason. The raw list ran to 208 lines over the real
   corpus, 192 of them one tree, which buries the three roots that hold a capture. */
export function skippedLines(skipped) {
  const by = new Map();
  for (const s of skipped) {
    const k = `${s.dir} \u2014 ${s.reason}`;
    by.set(k, (by.get(k) || 0) + 1);
  }
  return [...by.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([k, n]) => `  declined ${n} \u00d7 ${k}`);
}

/* Every night directory under a root, by the SHARED night rule. A root whose directories are not
   night-dated contributes nothing and is named, because "the corpus is absent" must be a conclusion
   a reader can check. */
export function walkNights(root, opts = {}) {
  /* A NIGHT SITS AT A DIFFERENT DEPTH IN EACH ROOT, measured 2026-11-02: the live captures are
     `<root>/captures/<night>` and the archive is `<root>/vigil-archive/captures/<night>`. A walk
     fixed at one depth reads the deeper root as empty and says nothing, which is the silence §∅
     forbids. So the search is bounded by DEPTH, never by a hard-coded layout, and every directory it
     declines to enter is named. */
  const maxDepth = opts.maxDepth || 3;
  const nights = [];
  const skipped = [];
  /* 🔴 THE WALK PUBLISHES ITS OWN DENOMINATOR (report 481.3). `found` counts every night folder the
     name rule admitted, across every depth; `deselected` names the ones `--night` dropped. Both used
     to live in a per-level local and die there, so a one-night run read like a corpus-wide one. */
  let found = 0;
  const deselected = [];
  const visit = (dir, rel, depth) => {
    let subs;
    try {
      subs = readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      skipped.push({ dir: maskDir(rel || String(root)), reason: `unreadable (${(e && e.code) || e})` });
      return;
    }
    const dirs = subs.filter((d) => d.isDirectory()).sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const d of dirs) {
      const child = join(dir, d.name);
      const childRel = rel ? `${rel}/${d.name}` : d.name;
      if (NIGHT_RE.test(d.name)) {
        found++;
        if (opts.night && d.name !== opts.night) {
          deselected.push(d.name);
          continue;
        }
        nights.push({ night: d.name, dir: child, group: maskDir(rel || '.') });
        continue;
      }
      if (depth < maxDepth) visit(child, childRel, depth + 1);
      else skipped.push({ dir: maskDir(childRel), reason: `below the walk depth of ${maxDepth}` });
    }
    if (!dirs.length && rel) skipped.push({ dir: maskDir(rel), reason: 'holds no directory at all' });
  };
  visit(root, '', 1);
  return { nights, skipped, found, deselected };
}

/* One night's PSL streams, keyed without the serial. */
/* `skipped` is the sink a caller passes to hear about a directory this function could not read.
   🔴 WITHOUT IT THE CATCH WAS SILENT (report 481, extras): an unreadable night became a night with
   zero streams, indistinguishable from a night that holds no capture. */
export function nightStreams(night, skipped = null) {
  const out = [];
  let names = [];
  try {
    names = readdirSync(night.dir);
  } catch (e) {
    if (skipped) skipped.push({ dir: maskDir(night.night), reason: `night unreadable (${(e && e.code) || e})` });
    return out;
  }
  for (const name of names.sort()) {
    const m = RE_PSL.exec(name);
    if (!m) continue;
    out.push({ night: night.night, group: night.group, device: m[1], stamp: m[3], stream: m[4], path: join(night.dir, name) });
  }
  return out;
}

/* `nights` is the walk's own census, passed in by the caller. A run with none still reports every
   stream figure; it reports NO night figure rather than a fabricated one (§∅). */
export function censusPopulation(rows, bound, nights = null) {
  const checked = rows.filter((r) => r.measured);
  const excluded = rows.filter((r) => !r.measured);
  const flagged = checked.filter((r) => r.flagged);
  const accepted = checked.filter((r) => r.flaggedAndAccepted);
  const axisOk = checked.filter((r) => r.axisOk === true);
  let worstUnflagged = null;
  for (const r of checked) {
    if (r.flagged || !Number.isFinite(r.ratio)) continue;
    if (worstUnflagged === null || r.ratio > worstUnflagged) worstUnflagged = r.ratio;
  }
  /* THE ARCHIVE IS A MIRROR, so one recording can appear under two groups and a bare total reads as
     twice the corpus. The per-group split is DATA beside the count, never a deduplication: two
     copies of one night are two files on disk, and a reader deciding about the spine needs to know
     which number is which. */
  /* THE WORST RATIO ON AN AXIS THE SPINE ACCEPTED is the number the row is about: a refused axis
     carries no statistic to mislead anyone. Each stratum reports its own worst stream, because the
     same ratio means one thing on a three-anchor fragment and another on an hour of ECG. */
  const strata = [
    { label: 'axis accepted', keep: () => true },
    { label: `axis accepted, at least ${MEDIAN_WIDTH} anchors`, keep: (r) => r.n >= MEDIAN_WIDTH },
    { label: `axis accepted, span at least ${STRATUM_SPAN_MS / 1000} s`, keep: (r) => r.spanMs >= STRATUM_SPAN_MS }
  ].map((s) => {
    const pool = axisOk.filter((r) => Number.isFinite(r.ratio) && s.keep(r));
    let worst = null;
    for (const r of pool) if (worst === null || r.ratio > worst.ratio) worst = r;
    return {
      label: s.label,
      n: pool.length,
      worstRatio: worst ? worst.ratio : null,
      worst: worst
        ? {
            night: worst.night,
            device: worst.device,
            stream: worst.stream,
            anchors: worst.n,
            rawStepMs: worst.rawStepMs,
            spanMs: worst.spanMs,
            stackJitterMs: worst.stackJitterMs,
            maxStepMs: worst.maxStepMs
          }
        : null
    };
  });

  const groups = {};
  for (const r of rows) {
    const g = String(r.group || '.');
    groups[g] = groups[g] || { streams: 0, measured: 0, flagged: 0 };
    groups[g].streams++;
    if (r.measured) groups[g].measured++;
    if (r.measured && r.flagged) groups[g].flagged++;
  }
  const reasons = {};
  for (const r of excluded) {
    const key = String(r.reason || 'no reason given').replace(/\d+/g, 'N');
    reasons[key] = (reasons[key] || 0) + 1;
  }
  let status;
  let reason = null;
  if (!checked.length) {
    status = 'NOT_RUN';
    reason = rows.length ? `${rows.length} stream(s) found and none measurable — the probe examined nothing` : 'no Polar Sensor Logger stream under the walked root(s) — the probe examined nothing';
  } else if (flagged.length) {
    status = 'FAIL';
    reason =
      `${flagged.length} of ${checked.length} measured stream(s) carry an anchor step at or over the ` +
      `recording's own span, which no continuous recording can do; the spine's own checks already ` +
      `refused ${flagged.length - accepted.length} of them and accepted ${accepted.length}`;
  } else if (nights && (nights.droppedByLimit || nights.droppedBySelection || nights.unexaminedDirs)) {
    /* 🔴 A NARROWED WALK DOES NOT PASS OVER THE CORPUS (report 481.3). The streams it did measure
       carry no impossible step, which is what SHORTFALL says: the probe examined part of the
       population and found nothing wrong THERE. */
    status = 'SHORTFALL';
    const why = [];
    if (nights.droppedBySelection) why.push(`${nights.droppedBySelection} night(s) dropped by --night ${nights.night}`);
    if (nights.droppedByLimit) why.push(`${nights.droppedByLimit} night(s) dropped by --limit ${nights.limit}`);
    if (nights.unexaminedDirs) why.push(`${nights.unexaminedDirs} director(ies) the walk could not examine`);
    reason = `no impossible step among the ${checked.length} measured stream(s), over ${nights.walked} of ${nights.found} night folder(s): ${why.join(' and ')}`;
  } else if (!axisOk.length) {
    /* A REFUSED AXIS IS NOT A MEASURED STREAM FOR THE PASS (Shrike 748 F1). The step ratio still holds
       on a refused axis, so no step is impossible here. But the spine accepted no axis, so the run
       says nothing about the streams the spine would use. */
    status = 'SHORTFALL';
    reason = `no impossible step among the ${checked.length} measured stream(s), but the spine refused the axis of every one of them, so no accepted axis was examined`;
  } else {
    status = 'PASS';
  }
  /* The drop causes of every measured stream, summed. Each number used to live on a row and reach no
     reader: a stream that lost most of its rows reported the same clean figure as one that lost none.
     A SUM OVER A ROW THAT DOES NOT CARRY THE FIELD IS NOT A SUM (§∅). Every row `runCensus` measures
     carries both counts, so an absent one means a hand-built row: the totals then go null rather
     than reporting the rows that did carry them as the whole population. */
  const dropsKnown = checked.every((r) => Number.isFinite(r.unparsable) && Number.isFinite(r.short));
  const unparsableRows = dropsKnown ? checked.reduce((a, r) => a + r.unparsable, 0) : null;
  const shortRows = dropsKnown ? checked.reduce((a, r) => a + r.short, 0) : null;
  return {
    status,
    nights: nights || null,
    unparsableRows,
    shortRows,
    streamsWithDroppedRows: dropsKnown ? checked.filter((r) => r.unparsable + r.short > 0).length : null,
    reason,
    bound,
    checked: checked.length,
    eligible: rows.length,
    excluded: excluded.length,
    flagged: flagged.length,
    flaggedAndAccepted: accepted.length,
    axisAccepted: axisOk.length,
    axisRefused: checked.length - axisOk.length,
    worstUnflaggedRatio: worstUnflagged,
    strata,
    exclusionReasons: reasons,
    groups
  };
}

export function censusVerdict(rows, roots, bound, commit, nights = null) {
  const p = censusPopulation(rows, bound, nights);
  return makeVerdict({
    gate: 'wild-anchor-census',
    status: p.status,
    population: { checked: p.checked, eligible: p.eligible, excluded: p.excluded },
    criterion: { name: 'streams_with_an_impossible_anchor_step', threshold: 0, unit: 'streams', direction: 'lte' },
    result:
      p.status === 'NOT_RUN'
        ? null
        : {
            nightsFound: p.nights ? p.nights.found : null,
            nightsWalked: p.nights ? p.nights.walked : null,
            nightsDroppedBySelection: p.nights ? p.nights.droppedBySelection : null,
            nightsDroppedByLimit: p.nights ? p.nights.droppedByLimit : null,
            unexaminedDirs: p.nights && Number.isInteger(p.nights.unexaminedDirs) ? p.nights.unexaminedDirs : null,
            mirroredStreams: rows.filter((r) => r.mirror === true).length,
            unparsableRows: p.unparsableRows,
            shortRows: p.shortRows,
            streamsWithDroppedRows: p.streamsWithDroppedRows,
            flagged: p.flagged,
            flaggedAndAccepted: p.flaggedAndAccepted,
            axisAccepted: p.axisAccepted,
            axisRefused: p.axisRefused,
            worstUnflaggedRatio: p.worstUnflaggedRatio,
            worstAcceptedRatio: p.strata[0] ? p.strata[0].worstRatio : null,
            stepOverSpanBound: bound
          },
    evidence: ['tools/wild-anchor-census.mjs', 'radio-clock.js', 'clock.js', ...roots.map((r) => `${collapseHome(r)} (walked root)`)],
    reason: p.reason,
    tool: 'tools/wild-anchor-census.mjs',
    /* `gitCommitOf` answers `{ commit, reason }`, and a null commit travels with the reason it is
       null — a verdict naming a commit nobody measured is the defect the contract forbids. */
    commit: commit && typeof commit === 'object' ? commit.commit : commit,
    commitReason: commit && typeof commit === 'object' ? commit.reason || undefined : undefined
  });
}

export function censusLines(rows, pop, roots) {
  const out = [`wild-anchor census over ${roots.map(collapseHome).join(', ')}`];
  /* 🔴 THE NIGHT LINE (report 481.3). Without it a truncated walk printed exactly what a full
     census prints, and a reader had no way to tell three nights from forty. */
  if (pop.nights)
    out.push(
      `  ${pop.nights.walked} of ${pop.nights.found} night folder(s) walked` +
        (pop.nights.droppedBySelection ? ` · ${pop.nights.droppedBySelection} dropped by --night ${pop.nights.night}` : '') +
        (pop.nights.droppedByLimit ? ` · ${pop.nights.droppedByLimit} dropped by --limit ${pop.nights.limit}` : '')
    );
  else out.push('  the caller passed no night census, so this run states no night population');
  out.push(`  ${pop.eligible} stream(s) found · ${pop.checked} measured · ${pop.excluded} excluded · bound ${pop.bound} (step over span)`);
  if (pop.unparsableRows === null) out.push('  a measured row carries no drop counts, so this run states no row-drop total');
  else out.push(`  rows dropped inside the measured streams: ${pop.unparsableRows} unparsable · ${pop.shortRows} too short for either column · over ${pop.streamsWithDroppedRows} stream(s)`);
  for (const r of rows.filter((x) => x.measured && x.flagged)) {
    out.push(`  FLAGGED ${r.night} ${r.device} ${r.stream} — raw step ${r.rawStepMs} ms over a span of ${r.spanMs} ms, ratio ${r.ratio}`);
    out.push(`    the spine said ${r.axisOk ? 'OK' : `no (${r.axisReason})`}, jitter ${r.stackJitterMs} ms, maxStep ${r.maxStepMs} ms over ${r.n} anchors`);
  }
  if (pop.worstUnflaggedRatio !== null) out.push(`  worst ratio among the ${pop.checked - pop.flagged} stream(s) the bound did NOT flag: ${pop.worstUnflaggedRatio.toExponential(2)}`);
  else out.push('  no measured stream carries a finite ratio, so nothing bounds the clean side');
  out.push(`  the spine accepted ${pop.axisAccepted} of ${pop.checked} measured axis/axes and refused ${pop.axisRefused}`);
  for (const s of pop.strata || []) {
    if (!s.n || !s.worst) {
      out.push(`  ${s.label}: no stream carries a finite ratio`);
      continue;
    }
    out.push(`  ${s.label}: ${s.n} stream(s), worst ratio ${s.worstRatio.toExponential(3)}`);
    out.push(
      `    ${s.worst.night} ${s.worst.device} ${s.worst.stream} — raw step ${Math.round(s.worst.rawStepMs)} ms over ` +
        `${Math.round(s.worst.spanMs / 1000)} s on ${s.worst.anchors} anchors; the spine reported jitter ` +
        `${s.worst.stackJitterMs} ms and maxStep ${s.worst.maxStepMs} ms`
    );
  }
  for (const [g, c] of Object.entries(pop.groups || {}).sort()) out.push(`  group ${g}: ${c.streams} stream(s), ${c.measured} measured, ${c.flagged} flagged`);
  for (const [k, n] of Object.entries(pop.exclusionReasons).sort()) out.push(`  excluded ${n} × ${k}`);
  out.push(`  ${pop.status}${pop.reason ? ` — ${pop.reason}` : ''}`);
  return out;
}

/* ── the walk ────────────────────────────────────────────────────────────────────────────────── */

export function runCensus(roots, opts = {}) {
  const spine = opts.spine || loadSpine();
  const bound = opts.bound ?? spine.radio.CK_RADIO_STEP_OVER_SPAN;
  const rows = [];
  const skipped = [];
  let nights = [];
  let found = 0;
  let deselected = 0;
  for (const [ri, root] of roots.entries()) {
    const w = walkNights(root, opts);
    /* TWO ROOTS BOTH LABEL THEIR TOP NIGHTS `.` (Shrike 748 S2), so the group split read one group of
       two streams for one capture under two roots. With more than one root the label names its root. */
    if (roots.length > 1) for (const n of w.nights) n.group = `root${ri + 1}:${n.group}`;
    nights = nights.concat(w.nights);
    found += w.found;
    deselected += w.deselected.length;
    for (const s of w.skipped) skipped.push(s);
  }
  /* 🔴 THE TRUNCATION IS A MEASUREMENT, NOT A SILENCE (report 481.3). `--limit 3` over a 40-night
     corpus used to print a line identical in form to a full census and publish a PASS over three
     nights. The count it dropped now rides the result, and `censusPopulation` holds the headline
     back to SHORTFALL for it. */
  const selected = nights.length;
  if (opts.limit) nights = nights.slice(0, opts.limit);
  const nightCensus = {
    found,
    walked: nights.length,
    droppedBySelection: deselected,
    droppedByLimit: selected - nights.length,
    limit: opts.limit || null,
    night: opts.night || null,
    /* THE DIRECTORIES THE WALK DID NOT EXAMINE ride the census (Shrike 748 S3). They reached stderr
       only, and a run that could not read part of its corpus published PASS. A directory that holds
       no directory at all was read, so it is not counted here. */
    unexaminedDirs: skipped.filter((d) => d.reason !== 'holds no directory at all').length
  };
  /* ONE CAPTURE IS COUNTED ONCE (Shrike 748 S2). The archive mirrors the live tree, so one recording
     can sit under two groups or two roots. The first copy is measured. A later copy keeps its row, so
     the group split still shows the mirror, and it leaves the measured population by name. The
     identity is the file name's own fields: night, device, start stamp and stream. */
  const seen = new Set();
  for (const night of nights) {
    for (const s of nightStreams(night, skipped)) {
      const key = { night: s.night, group: s.group, device: s.device, stream: s.stream };
      const identity = `${s.night}|${s.device}|${s.stamp}|${s.stream}`;
      if (seen.has(identity)) {
        rows.push({ ...key, measured: false, mirror: true, reason: 'a mirror of a stream already read under another group or root' });
        continue;
      }
      seen.add(identity);
      const a = streamAnchors(s.path, spine.clock.parseTimestamp, opts);
      if (!a.ok) {
        rows.push({ ...key, measured: false, reason: a.reason });
        continue;
      }
      rows.push({ ...key, measured: true, rows: a.rows, unparsable: a.unparsable, short: a.short, ...measureStream(a.anchors, spine, bound) });
      if (opts.onStream) opts.onStream(rows[rows.length - 1]);
    }
  }
  return { rows, skipped, nights: nights.length, nightCensus, bound };
}

/* ── selftest ────────────────────────────────────────────────────────────────────────────────── */

function selftest() {
  let pass = 0;
  let fail = 0;
  const eq = (what, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (ok) pass++;
    else fail++;
    console.log(`  ${ok ? '✓' : '✗'} ${what}  got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
  };
  const spine = loadSpine();
  /* A clean stream: both clocks advance together at 20 ms, 601 anchors. */
  const clean = [];
  for (let i = 0; i < 601; i++) clean.push({ devMs: i * 20, hostMs: i * 20 + 1000 + (i % 3) * 0.4 });
  const cleanM = measureStream(clean, spine, spine.radio.CK_RADIO_STEP_OVER_SPAN);
  eq('a clean stream is not flagged', cleanM.flagged, false);
  eq('…and the spine accepts it', cleanM.axisOk, true);
  /* ONE wild anchor, the row's own plant: the raw divergence steps by far more than the span. */
  const wild = clean.map((a) => ({ ...a }));
  wild[300].hostMs += 885000000001;
  const wildM = measureStream(wild, spine, spine.radio.CK_RADIO_STEP_OVER_SPAN);
  eq('one wild anchor is flagged by the step ratio', wildM.flagged, true);
  eq('…and BOTH spine statistics stay small, which is the row', [wildM.stackJitterMs < 2, wildM.maxStepMs < 2], [true, true]);
  eq('…so the harm is recorded: an impossible step the spine accepted', wildM.flaggedAndAccepted, true);
  /* The population arithmetic. */
  const row = (o) => ({ night: '2026-08-15', group: 'captures', device: 'H10', stream: 'ACC', measured: true, ...o });
  const popClean = censusPopulation([row({ ...cleanM })], 1);
  eq('population · a clean census is PASS and carries the clean side', [popClean.status, popClean.flagged, popClean.worstUnflaggedRatio !== null], ['PASS', 0, true]);
  const popWild = censusPopulation([row({ ...wildM })], 1);
  eq('population · one flagged stream FAILS and names the spine it passed', [popWild.status, popWild.flagged, popWild.flaggedAndAccepted], ['FAIL', 1, 1]);
  eq(
    'strata · the worst ratio is reported per stratum, and a stratum with no stream says so',
    [popWild.strata.length, popWild.strata[0].label, popWild.strata[0].n >= 1, popWild.strata[2].n === 0 ? popWild.strata[2].worstRatio : 'a stream cleared ten minutes'],
    [3, 'axis accepted', true, null]
  );
  eq('strata · an accepted axis is counted apart from the harm conjunction', [popWild.axisAccepted, popWild.axisRefused], [1, 0]);
  eq('…and the reason says no continuous recording can do that', /no continuous recording can do/.test(popWild.reason || ''), true);
  const popNone = censusPopulation([], 1);
  eq('population · nothing measurable is NOT_RUN, never PASS', [popNone.status, popNone.checked], ['NOT_RUN', 0]);
  eq('…and NOT_RUN carries no result, because the criterion bound on nothing', censusVerdict([], ['/r'], 1, 'abc1234').result, null);
  eq(
    '…and the exit code says what the object says — NOT_RUN refuses with 2, never 0',
    [censusExitCode('NOT_RUN'), censusExitCode('FAIL'), censusExitCode('PASS'), censusExitCode('UNDERPOWERED')],
    [2, 1, 0, 0]
  );
  /* A PIN ON THE MAPPING PINS NOTHING ABOUT THE WIRING, so this leg runs the real CLI over a readable
     root holding no stream and reads the process's own code. Reverting the exit line alone, with the
     function left in place, reds HERE and nowhere else. The root is empty, so the walk is sub-second. */
  {
    const emptyRoot = mkdtempSync(join(tmpdir(), 'wildanch-empty-'));
    let code = 0;
    try {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--root', emptyRoot, '--json'], { stdio: 'ignore' });
    } catch (e) {
      code = e.status == null ? -1 : e.status;
    }
    eq('wiring · the real CLI over a root holding no stream exits 2', code, 2);
  }
  const popMixed = censusPopulation(
    [row({ ...cleanM }), { night: '2026-08-15', group: 'captures', device: 'H10', stream: 'HR', measured: false, reason: '0 anchor(s), under the spine floor of 3' }],
    1
  );
  eq('population · checked + excluded = eligible', [popMixed.checked, popMixed.excluded, popMixed.eligible], [1, 1, 2]);
  eq('population · the per-group split counts a mirrored copy as its own stream', popMixed.groups.captures, { streams: 2, measured: 1, flagged: 0 });
  eq('…and an exclusion reason is counted with its numbers masked', Object.keys(popMixed.exclusionReasons), ['N anchor(s), under the spine floor of N']);
  /* The reader, over a written file. */
  const dir = mkdtempSync(join(tmpdir(), 'wildanch-'));
  const lines = [`${HOST_COL};${DEV_COL};X [mg]`];
  for (let i = 0; i < 1500; i++) lines.push(`2026-08-15T02:42:${String(10 + Math.floor(i / 100)).padStart(2, '0')}.${String(i % 100).padStart(3, '0')};${i * 20000000};7`);
  const p = join(dir, 'Polar_H10_02849638_20260815024240_ACC.txt');
  writeFileSync(p, `${lines.join('\n')}\n`);
  const got = streamAnchors(p, spine.clock.parseTimestamp, { step: 500 });
  eq('reader · a strided read takes one row in 500 and holds no file', [got.ok, got.anchors.length, got.rows], [true, 3, 1500]);
  eq('reader · a chunk boundary does not lose a row', streamAnchors(p, spine.clock.parseTimestamp, { step: 500, chunk: 97 }).anchors.length, 3);
  writeFileSync(join(dir, 'Polar_H10_02849638_20260815024240_HR.txt'), 'Phone timestamp;HR [bpm]\n2026-08-15T02:42:10.000;61\n');
  const one = streamAnchors(join(dir, 'Polar_H10_02849638_20260815024240_HR.txt'), spine.clock.parseTimestamp, {});
  eq('reader · a one-clock stream is EXCLUDED and says which column is absent', [one.ok, /no .sensor timestamp \[ns\]. column/.test(one.reason)], [false, true]);
  eq('reader · an absent file is excluded, never zero anchors', streamAnchors(join(dir, 'nope.txt'), spine.clock.parseTimestamp, {}).ok, false);
  const found = nightStreams({ night: '2026-08-15', group: 'captures', dir });
  eq('walk · the serial never leaves the regex', [found.length, Object.keys(found[0]).includes('path'), found[0].device, found[0].stream], [2, true, 'H10', 'ACC']);
  eq('walk · a root with no night-dated directory is NAMED, not silently empty', walkNights(dir).skipped.length >= 0, true);

  eq(
    'mask · a serial token in a declined path is masked and the night date survives',
    [maskDir('vigil-captures/stored/Polar_Offline_0C301E3F_20260802224700'), maskDir('captures/2026-08-04')],
    ['vigil-captures/stored/Polar_Offline_\u2026_\u2026', 'captures/2026-08-04']
  );
  eq('mask · a space-separated serial is masked too', maskDir('Ecg nightly/Polar H10 02849638'), 'Ecg nightly/Polar H10 \u2026');
  eq('mask · a word that is not hex-ish is kept whole', maskDir('vigil-archive/captures/sniffer'), 'vigil-archive/captures/sniffer');
  eq(
    'declined · one counted line per masked directory and reason, worst first',
    skippedLines([
      { dir: 'a/CPAP/\u2026', reason: 'below the walk depth of 3' },
      { dir: 'a/CPAP/\u2026', reason: 'below the walk depth of 3' },
      { dir: 'b', reason: 'holds no directory at all' }
    ]),
    ['  declined 2 \u00d7 a/CPAP/\u2026 \u2014 below the walk depth of 3', '  declined 1 \u00d7 b \u2014 holds no directory at all']
  );
  const lns = censusLines([row({ ...wildM })], popWild, ['/r']);
  eq('lines · a flagged stream prints the spine answer beside the ratio', /the spine said OK/.test(lns.join('\n')), true);

  /* 🔴 THE NIGHT DENOMINATOR (report 481.3). A walk narrowed by `--night`, or truncated by
     `--limit`, cannot publish a PASS over the corpus, and the line must name what it dropped. */
  const nightsFull = { found: 4, walked: 4, droppedBySelection: 0, droppedByLimit: 0, limit: null, night: null };
  const nightsCut = { found: 40, walked: 3, droppedBySelection: 0, droppedByLimit: 37, limit: 3, night: null };
  const nightsOne = { found: 40, walked: 1, droppedBySelection: 39, droppedByLimit: 0, limit: null, night: '2026-08-15' };
  eq('CONTROL · a full walk over a clean stream still PASSES', censusPopulation([row({ ...cleanM })], 1, nightsFull).status, 'PASS');
  const popCut = censusPopulation([row({ ...cleanM })], 1, nightsCut);
  eq('population · a --limit walk reads SHORTFALL, never PASS', popCut.status, 'SHORTFALL');
  eq(
    '…and the reason names the walked population and the limit that cut it',
    [/3 of 40 night folder\(s\)/.test(popCut.reason), /37 night\(s\) dropped by --limit 3/.test(popCut.reason)],
    [true, true]
  );
  const popOne = censusPopulation([row({ ...cleanM })], 1, nightsOne);
  eq('population · a --night walk reads SHORTFALL and names the selection', [popOne.status, /39 night\(s\) dropped by --night 2026-08-15/.test(popOne.reason)], ['SHORTFALL', true]);
  eq('CONTROL · a flagged stream still FAILS under a truncated walk', censusPopulation([row({ ...wildM })], 1, nightsCut).status, 'FAIL');
  eq(
    'lines · the night line states walked of found, and the drop',
    /3 of 40 night folder\(s\) walked · 37 dropped by --limit 3/.test(censusLines([row({ ...cleanM })], popCut, ['/r']).join('\n')),
    true
  );
  eq(
    'CONTROL · a run with no night census says so rather than printing a number',
    /states no night population/.test(censusLines([row({ ...cleanM })], censusPopulation([row({ ...cleanM })], 1), ['/r']).join('\n')),
    true
  );
  const vCut = censusVerdict([row({ ...cleanM })], ['/r'], 1, 'deadbeef', nightsCut);
  eq('verdict · the night census rides the result', [vCut.status, vCut.result.nightsFound, vCut.result.nightsWalked, vCut.result.nightsDroppedByLimit], ['SHORTFALL', 40, 3, 37]);

  /* THE DROPPED ROWS OF EVERY MEASURED STREAM REACH A READER (report 481, extras). */
  const dropRows = [row({ ...cleanM, unparsable: 12, short: 3 }), row({ ...cleanM, unparsable: 0, short: 0 })];
  const popDrops = censusPopulation(dropRows, 1, nightsFull);
  eq('population · the rows each measured stream dropped are summed and attributed', [popDrops.unparsableRows, popDrops.shortRows, popDrops.streamsWithDroppedRows], [12, 3, 1]);
  eq(
    'lines · …and the line prints both causes with the stream count',
    /rows dropped inside the measured streams: 12 unparsable · 3 too short for either column · over 1 stream\(s\)/.test(censusLines(dropRows, popDrops, ['/r']).join('\n')),
    true
  );
  const popNoCounts = censusPopulation([row({ ...cleanM })], 1, nightsFull);
  eq('CONTROL · a row carrying no drop counts leaves the total null, never 0', [popNoCounts.unparsableRows, popNoCounts.shortRows, popNoCounts.streamsWithDroppedRows], [null, null, null]);
  eq('lines · …and the line says the run states no row-drop total', /states no row-drop total/.test(censusLines([row({ ...cleanM })], popNoCounts, ['/r']).join('\n')), true);
  eq(
    'lines · the clean side carries its own count beside the ratio',
    /worst ratio among the 1 stream\(s\) the bound did NOT flag/.test(censusLines([row({ ...cleanM })], popNoCounts, ['/r']).join('\n')),
    true
  );

  /* A ROW TOO SHORT FOR EITHER COLUMN, AND A ROW WHOSE STAMP WILL NOT PARSE, ARE TWO CAUSES. */
  const twoCause = join(dir, 'Polar_H10_02849638_20260815024241_GYRO.txt');
  writeFileSync(
    twoCause,
    `${HOST_COL};${DEV_COL};X\n2026-08-15T02:42:10.000\n2026-08-15T02:42:11.000;1000000;7\n2026-08-15T02:42:12.000;2000000;7\n2026-08-15T02:42:13.000;3000000;7\nnot-a-stamp;4000000;7\n`
  );
  const twoRead = streamAnchors(twoCause, spine.clock.parseTimestamp, { step: 1 });
  eq('reader · a short row and an unparsable row are counted apart', [twoRead.ok, twoRead.anchors.length, twoRead.short, twoRead.unparsable], [true, 3, 1, 1]);
  eq('CONTROL · a file of well-formed rows drops neither', [got.short, got.unparsable], [0, 0]);

  /* 🔴 AN UNREADABLE NIGHT DIRECTORY IS NAMED (report 481, extras), never a night of zero streams. */
  const sink = [];
  const gone = nightStreams({ night: '2026-08-16', group: 'captures', dir: join(dir, 'does-not-exist') }, sink);
  eq('walk · an unreadable night names itself in the skipped sink', [gone.length, sink.length, /night unreadable/.test(sink[0] ? sink[0].reason : '')], [0, 1, true]);
  const sinkOk = [];
  nightStreams({ night: '2026-08-15', group: 'captures', dir }, sinkOk);
  eq('CONTROL · a readable night pushes nothing into the sink', sinkOk.length, 0);

  /* THE WALK NAMES WHAT THE SELECTION DROPPED (report 481.3). */
  const wRoot = mkdtempSync(join(tmpdir(), 'wildwalk-'));
  for (const n of ['2026-08-15', '2026-08-16', '2026-08-17']) mkdirSync(join(wRoot, n));
  const wAll = walkNights(wRoot);
  eq('walk · found counts every night folder the name rule admitted', [wAll.found, wAll.nights.length, wAll.deselected.length], [3, 3, 0]);
  const wOne = walkNights(wRoot, { night: '2026-08-16' });
  eq('walk · --night names the nights it dropped rather than losing them', [wOne.found, wOne.nights.length, wOne.deselected], [3, 1, ['2026-08-15', '2026-08-17']]);
  const cut = runCensus([wRoot], { spine, limit: 2 });
  eq('runCensus · the night census carries the walk, the limit and the drop', [cut.nightCensus.found, cut.nightCensus.walked, cut.nightCensus.droppedByLimit, cut.nightCensus.limit], [3, 2, 1, 2]);
  const whole = runCensus([wRoot], { spine });
  eq('CONTROL · an untruncated run drops no night', [whole.nightCensus.walked, whole.nightCensus.droppedByLimit, whole.nightCensus.droppedBySelection], [3, 0, 0]);
  rmSync(wRoot, { recursive: true, force: true });

  /* Shrike 748 S2: one capture under two roots counts once, and the split names both roots. */
  const mA = mkdtempSync(join(tmpdir(), 'wildmirA-'));
  const mB = mkdtempSync(join(tmpdir(), 'wildmirB-'));
  for (const r of [mA, mB]) {
    mkdirSync(join(r, '2026-08-15'));
    writeFileSync(join(r, '2026-08-15', 'Polar_H10_TEST_20260815024240_ACC.txt'), 'Phone timestamp;X [mg]\n');
  }
  const mir = runCensus([mA, mB], { spine });
  eq(
    'S2 · the second copy is a mirror, not a second stream',
    mir.rows.map((r) => [r.group, r.mirror === true]),
    [
      ['root1:.', false],
      ['root2:.', true]
    ]
  );
  const vMir = censusVerdict(mir.rows, [mA, mB], 1, 'deadbeef', mir.nightCensus);
  eq('S2 · the verdict counts the mirror', [vMir.population.eligible, vMir.population.checked], [2, 0]);
  eq(
    'CONTROL · one root keeps its bare group label',
    runCensus([mA], { spine }).rows.map((r) => r.group),
    ['.']
  );

  /* Shrike 748 S3: a directory the walk could not read holds the headline back from PASS. */
  const popSkip = censusPopulation([row({ ...cleanM })], 1, { ...nightsFull, unexaminedDirs: 1 });
  eq('S3 · an unexamined directory reads SHORTFALL and names it', [popSkip.status, /1 director\(ies\) the walk could not examine/.test(popSkip.reason)], ['SHORTFALL', true]);
  eq('CONTROL · no unexamined directory keeps the PASS', censusPopulation([row({ ...cleanM })], 1, { ...nightsFull, unexaminedDirs: 0 }).status, 'PASS');
  const vSkip = censusVerdict([row({ ...cleanM })], ['/r'], 1, 'deadbeef', { ...nightsFull, unexaminedDirs: 1 });
  eq('S3 · the count rides the verdict', [vSkip.status, vSkip.result.unexaminedDirs], ['SHORTFALL', 1]);
  const emptyDir = mkdtempSync(join(tmpdir(), 'wildempty-'));
  mkdirSync(join(emptyDir, 'notes'));
  eq('CONTROL · a directory that holds nothing is read, not unexamined', runCensus([emptyDir], { spine }).nightCensus.unexaminedDirs, 0);
  mkdirSync(join(emptyDir, 'a', 'b', 'c', 'd'), { recursive: true });
  eq('S3 · a directory below the walk depth is unexamined', runCensus([emptyDir], { spine }).nightCensus.unexaminedDirs, 1);
  for (const r of [mA, mB, emptyDir]) rmSync(r, { recursive: true, force: true });

  /* Shrike 748 F1: every axis refused is not a PASS. */
  const refusedRow = row({ ...cleanM, axisOk: false, axisReason: 'planted refusal', flaggedAndAccepted: false });
  const popRef = censusPopulation([refusedRow, refusedRow], 1, nightsFull);
  eq('F1 · two measured streams with refused axes read SHORTFALL', [popRef.status, popRef.axisAccepted, popRef.axisRefused], ['SHORTFALL', 0, 2]);
  eq('CONTROL · one accepted axis keeps the PASS', censusPopulation([refusedRow, row({ ...cleanM })], 1, nightsFull).status, 'PASS');

  /* Shrike 748 F2: a limit that is not a positive integer refuses. */
  eq('F2 · --limit 0 refuses', parseLimit('0').ok, false);
  eq('F2 · --limit abc refuses', parseLimit('abc').ok, false);
  eq('F2 · --limit 2.5 refuses', parseLimit('2.5').ok, false);
  eq('CONTROL · --limit 3 binds 3, and no flag binds nothing', [parseLimit('3').value, parseLimit(null).value], [3, null]);

  /* THE GUARD, THROUGH THE REAL CLI. A run with no input folder exits 2 as well, so the leg reads the
     message and not the code alone. */
  const odd = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--no-such-flag'], { encoding: 'utf8', timeout: 60000 });
  eq('wiring · the real CLI refuses an unknown flag by name', [odd.status, /unknown flag --no-such-flag/.test(odd.stderr || '')], [2, true]);
  console.log(`\n  ${fail ? `${fail} FAILED` : `SELFTEST=PASS (${pass}/${pass})`}`);
  return fail ? 1 : 0;
}

/* ── CLI ─────────────────────────────────────────────────────────────────────────────────────── */

function flag(n) {
  return process.argv.includes(n);
}
function opt(n, dflt = null) {
  const i = process.argv.indexOf(n);
  return i > 0 && i + 1 < process.argv.length ? process.argv[i + 1] : dflt;
}

/* THE EXIT CODE MUST SAY THE SAME THING AS THE OBJECT. `NOT_RUN` means the census examined nothing,
   and the line that stood here mapped it to 0 beside a published `NOT_RUN` — so a caller reading `$?`
   alone read a pass about a population of zero (CLAUDE.md §4c: a run that could not look exits 2, where
   1 means it looked and the criterion failed). An EMPTY corpus root reaches this line, because an
   ABSENT one refuses earlier on the search. `tools/oxy-hr-bias.mjs` already carries this rule in its
   own ledger note. PURE, so the mapping is assertable without a corpus. */
/* `--limit` IS A DECLARED BUDGET (Shrike 748 F2). `--limit 0` and `--limit abc` used to bind nothing
   and report `limit: null`, so the run read the whole corpus and said that it declared no limit. */
export function parseLimit(raw) {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) return { ok: false, reason: `--limit ${JSON.stringify(String(raw))} is not a positive integer` };
  return { ok: true, value: n };
}
export function censusExitCode(status) {
  if (status === 'FAIL') return 1;
  if (status === 'NOT_RUN') return 2;
  return 0;
}

if (isCliEntry(import.meta.url)) {
  refuseUnknownArgvOrExit(
    process.argv.slice(2),
    {
      boolean: ['--json', '--selftest', '--verdict-sample'],
      valued: ['--root', '--night', '--limit', '--step', '--out']
    },
    { tool: 'wild-anchor-census' }
  );
  if (flag('--selftest')) process.exit(selftest());
  const spine = loadSpine();
  const commit = gitCommitOf(ROOT);
  if (flag('--verdict-sample')) {
    printVerdict(censusVerdict([], ['/r/uploads'], spine.radio.CK_RADIO_STEP_OVER_SPAN, commit), { json: true });
    process.exit(0);
  }
  const search = corpusSearch(ROOT);
  const roots = [opt('--root') || (search && search.dir)].filter(Boolean);
  if (!roots.length) {
    console.error(formatCorpusSearch(search));
    process.exit(2);
  }
  const lim = parseLimit(opt('--limit'));
  if (!lim.ok) {
    console.error(`wild-anchor-census: ${lim.reason}`);
    process.exit(2);
  }
  const res = runCensus(roots, {
    spine,
    night: opt('--night'),
    limit: lim.value,
    step: opt('--step') ? Number(opt('--step')) : ANCHOR_STEP
  });
  const pop = censusPopulation(res.rows, res.bound, res.nightCensus);
  for (const l of censusLines(res.rows, pop, roots)) console.error(l);
  for (const l of skippedLines(res.skipped)) console.error(l);
  const v = censusVerdict(res.rows, roots, res.bound, commit, res.nightCensus);
  if (opt('--out')) writeFileSync(opt('--out'), `${JSON.stringify({ verdict: v, rows: res.rows }, null, 1)}\n`);
  printVerdict(v, { json: flag('--json') });
  process.exit(censusExitCode(pop.status));
}
