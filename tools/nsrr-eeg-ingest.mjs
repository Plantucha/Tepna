#!/usr/bin/env node
/*
 * tools/nsrr-eeg-ingest.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═════════════════════════════════════════════════════════════════════════════
 * DOES `EEGDSP.ingestEDF` READ A REAL PSG EEG CHANNEL? — a POOL SCORER, not a tool.
 *
 * `briefs/EEGDEX-BUILD-BRIEF.md` has carried one stop since the 2026-09-20 re-scope: the EDF ingest
 * and the whole EEGDex surface were built, bundled and provenance-gated against a SEEDED SYNTHETIC
 * night, and "the ingest has never seen a real recording". The owner chose the dataset on 2026-11-29
 * (NSRR PSG EEG channels, board #10213 item 3). This scorer is that run.
 *
 * ── WHAT IS BEING DECIDED, AND WHAT IS NOT ────────────────────────────────────────────────────
 * DECIDED: the INGEST. Does `ingestEDF` accept a real NSRR PSG record, name the channel it took,
 * report a sampling rate and a header stamp, and hand back exactly the samples the EDF header
 * declares? That is the one path no real recording has ever walked.
 *
 * NOT decided here: whether the STAGER is right. A hypnogram scored against the expert labels is a
 * different claim with a different pre-stated band (`nsrr-stage-validate.mjs` holds the κ ≥ 0.60 one
 * for the ECG stager), it costs a GRU evaluation per epoch per record, and an ingest that is wrong
 * makes it meaningless. The ingest comes first and alone. The annotation XML is not read.
 *
 * ── THE STATISTIC IS AN EXACTNESS SHARE, NOT A COUNT OF SUCCESSES ─────────────────────────────
 * "`ok: true`" is too weak to validate an ingest: a de-interleave that dropped the last record of
 * every signal, or took a stride one channel wide, still returns `ok` with plausible samples. So a
 * record is EXACT only when all four hold:
 *
 *   1. `ok: true` — the ingest accepted the record;
 *   2. `fs > 0` and finite — §∅: the reader writes `fs: null` for "no periodic sampling";
 *   3. `samples.length === recordsRead * spr` — the sample count the HEADER declares, with `spr` the
 *      picked channel's samples per record and its rate `spr / recDurSec` held against the ingest's
 *      `fs` (Shrike report 805 F1); an EDF+D file placed by its onsets expects its onset span instead,
 *      computed from the header fields the ingest does not return, so the two cannot agree by
 *      construction. `recordsRead` (not `numRecords`) is the right factor: the reader clamps a
 *      truncated final record and says so, and a tolerated truncation is not an ingest defect;
 *   4. `t0Ms !== null` — a parsed header stamp. §🔒.6 says an unparseable stamp is `null` and never
 *      a fabricated date, so a `null` here is HONEST code and a FAILING ingest at the same time:
 *      every epoch stamp downstream is then null. It is counted as inexact and named, not excused.
 *
 * A record that misses any of the four is reported with the reason that names WHICH, so a shortfall
 * is readable without a per-record file.
 *
 * ── §∅ — THE QUALITY FIGURES ARE SHARES OF A NAMED DENOMINATOR, AND AN ABSENT ONE IS null ─────
 * Beside the exactness decision each record contributes a pooled census of the channel itself:
 * non-finite samples (absence that reached the DSP), samples sitting ON a declared physical rail
 * (a clip is a sample AT A DECLARED BOUND, never a sample that looks loud — so a record whose header
 * declares no `physMin`/`physMax` contributes `railShare: null`, never `0`), and the label the
 * auto-pick took. These describe the corpus; they decide nothing.
 *
 * ── POOLED FIGURES ONLY — THE NSRR TERMS ──────────────────────────────────────────────────────
 * The owner's standing NSRR ruling is aggregate derived values only, never corpus bytes and no
 * per-night data in the repository. Every figure this scorer publishes is a pooled share, a pooled
 * median or a histogram over records. The per-record rows the pool writes go to the pool's own
 * `--out` under `.cache/`, which is not tracked; `liveStat.detail` carries nothing keyed to a record.
 * `recordsNamed` is the one exception the discipline requires and it names only the shortfall: a
 * record that was NOT exact is named by its reason bucket, with a count, never by its id.
 *
 * ── THE VERDICT (tepna.verdict/1) — a DECLARED pool scorer ────────────────────────────────────
 * `CRITERION` + `verdict()` are exported, so `nsrr-score-pool.mjs` emits a decided object rather
 * than UNKNOWN. The band is PRE-STATED from the ingest's own written contract and not from this
 * corpus's distribution — `ingestEDF`'s comment says "NO SILENT FALLBACK … a NAMED refusal", and
 * §∅ says an absent field is null, so the contract allows exactly two outcomes per record: an exact
 * ingest, or a named refusal. The band therefore is:
 *
 *   PASS          exactShare >= 99.5 % AND no record threw
 *   FAIL          exactShare < 99.5 %, the reason naming the dominant bucket and its share — or ANY
 *                 record threw, because a throw is the one outcome the ingest's contract forbids:
 *                 a refusal must be a named return value, and an exception one layer up reads as
 *                 "this file has no EEG"
 *   UNDERPOWERED  fewer than MIN_RECORDS (100) records scored
 *   NOT_RUN       no record scored
 *
 * ⚠️ DISCLOSED: four records (shhs1-200001/200002/200003/200010) were probed by hand before the band
 * was written, to establish that the path runs at all. All four were exact. The band is the
 * contract's, not theirs — 99.5 % over 5,136 records tolerates 25 named refusals, which no reading of
 * four records could have suggested.
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { exitFor } from './verdict-exit.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DexBuild = createRequire(import.meta.url)(join(ROOT, 'tools', 'build-core.js'));

/* The realm is the BUNDLE'S compute closure for the ingest, in the bundle's own order
   (`EEGDex.src.html`). `cpapdex-edf.js` holds the reader `ingestEDF` delegates to and `clock.js`
   holds `DexClock`, which EEGDex carries since 2026-11-15; the three stage modules and `sq-table.js`
   load because `eegdex-dsp.js` resolves them at CALL time and refuses BY NAME without them — a realm
   missing one would not throw here, it would make a later staging arm read `null` everywhere.
   `stage-formula.js` joins them because `EEGSTAGE` delegates `prepare`, `pfeat55` and `softmax` to
   it since 2026-11-30; that one DOES throw by name, so its absence is loud rather than silent. */
const REALM_SOURCES = [
  'kernel-constants.js',
  'signal-frame.js',
  'cpapdex-edf.js',
  'clock.js',
  'muse-frame.js',
  'eegdex-stage-features.js',
  'stage-formula.js',
  'eegdex-stage-model.js',
  'eegdex-stage-net.js',
  'sq-table.js',
  'eegdex-dsp.js'
];

export const MIN_RECORDS = 100;
export const EXACT_SHARE_MIN = 99.5;

export function makeRealm() {
  const sandbox = {};
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.console = console;
  sandbox.setTimeout = setTimeout;
  sandbox.clearTimeout = clearTimeout;
  sandbox.__DEX_NAMESPACED__ = true;
  /* Inert by design, exactly as the ODI realm's stub is: nothing in the ingest path renders, and a
     stub that pretended to build DOM could let a render-dependent path appear to work. */
  const el = () => ({ style: {}, setAttribute() {}, appendChild() {}, addEventListener() {}, classList: { add() {}, remove() {} } });
  sandbox.document = {
    createElement: el,
    createElementNS: el,
    createTextNode: () => ({}),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    head: { appendChild() {} },
    body: { appendChild() {} },
    documentElement: { outerHTML: '' }
  };
  sandbox.navigator = { userAgent: 'node' };
  sandbox.location = { href: 'file:///' };
  const ctx = vm.createContext(sandbox);
  for (const f of REALM_SOURCES) {
    const p = join(ROOT, f);
    if (!existsSync(p)) throw new Error('module not found: ' + f);
    vm.runInContext(DexBuild.classicify(readFileSync(p, 'utf8')), ctx, { filename: f });
  }
  /* Named, not assumed. `ingestEDF` returns `edf-reader-absent` when `CpapEdf` is missing, so a
     realm without the reader would score every record as a refusal and look like a corpus finding. */
  if (!ctx.EEGDSP || typeof ctx.EEGDSP.ingestEDF !== 'function') throw new Error('nsrr-eeg-ingest: EEGDSP.ingestEDF did not load');
  if (!ctx.CpapEdf || typeof ctx.CpapEdf.readEDF !== 'function') throw new Error('nsrr-eeg-ingest: CpapEdf.readEDF did not load');
  return ctx;
}

export function toArrayBuffer(b) {
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
}

export function median(v) {
  const a = (v || []).filter((x) => x != null && isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : +((a[m - 1] + a[m]) / 2).toFixed(6);
}

/* THE AUTO-PICK IS ORDER-DEPENDENT, AND THAT IS MEASURABLE FROM THE LABELS ALONE.
   `ingestEDF` takes the FIRST label matching its EEG pattern, so the header's channel ORDER decides
   which derivation the node analyses. In SHHS1 the EEG labels appear as `EEG(sec)` then `EEG`, so the
   auto-pick takes the secondary derivation on every record. This is pure: given the label list it
   reproduces the pick and names the alternatives, so the pooled figure needs no second ingest call. */
export const EEG_LABEL_RE = /\b(EEG|C3|C4|O1|O2|F3|F4|F7|F8|Fp1|Fp2|Fpz|Cz|Pz|AF7|AF8|TP9|TP10)\b/i;
export function eegLabels(labels) {
  const hits = (labels || []).filter((l) => EEG_LABEL_RE.test(l));
  return { hits, picked: hits.length ? hits[0] : null, nAlternatives: Math.max(0, hits.length - 1) };
}

/* A clip is a sample AT A DECLARED BOUND. Without both bounds there is no rail, so the share is
   `null` — §∅: not measured is not zero. The comparison is on the physical value the reader already
   scaled, with a tolerance rather than `===`, because the digital-to-physical affine can land a rail
   sample a float epsilon past its bound.

   A SAMPLE PAST THE BOUND IS SIGNAL AND NO CLIP. Some headers give the range as a scale only. `rail` is
   the answer of `EEGDSP.railRangeOf` over the whole channel: the bound that is a limit for these
   samples, and the tolerance of the engine. The page and this tool then count one rail. With no `rail`
   the declared pair is read, and no record count stands behind it. */
export function railCensus(samples, physMin, physMax, rail) {
  const n = samples ? samples.length : 0;
  if (!n) return { nonFinite: 0, nonFiniteShare: null, atRail: null, railShare: null };
  let nonFinite = 0,
    atRail = 0;
  const lo = rail ? rail.lo : physMin;
  const hi = rail ? rail.hi : physMax;
  const haveRails = lo != null && hi != null && isFinite(lo) && isFinite(hi) && hi > lo;
  const tol = rail ? rail.tol : haveRails ? 1e-6 * Math.max(Math.abs(lo), Math.abs(hi)) : 0;
  for (let i = 0; i < n; i++) {
    const x = samples[i];
    if (!isFinite(x)) {
      nonFinite++;
      continue;
    }
    if (haveRails && (Math.abs(x - lo) <= tol || Math.abs(x - hi) <= tol)) atRail++;
  }
  return {
    nonFinite,
    nonFiniteShare: +((100 * nonFinite) / n).toFixed(6),
    atRail: haveRails ? atRail : null,
    railShare: haveRails ? +((100 * atRail) / n).toFixed(6) : null
  };
}

/* The four-part exactness test. Pure over an ingest result plus the header facts, so the selftest
   can plant each failure separately without an EDF. */
export function exactness(res, hdr) {
  if (!res || res.ok !== true) return { exact: false, bucket: 'refused:' + ((res && res.reason) || 'no-result') };
  if (!(res.fs > 0) || !isFinite(res.fs)) return { exact: false, bucket: 'no-sample-rate' };
  const n = res.samples ? res.samples.length : 0;
  /* Shrike report 805 F1: the expected count was `recordsRead * res.fs * recDurSec`. The reader sets
     `fs = spr / recDurSec`, so that product equalled the array length by algebra and could not fail.
     The count and the rate now come from the HEADER's samples per record for the channel the ingest
     picked. A file the reader placed by its EDF+D onsets is longer by its gaps, so its expected count
     is the onset span the header declares, not a false `sample-count-mismatch`. */
  const sig = hdr && hdr.signals && res.channel != null ? hdr.signals[res.channel] : null;
  const spr = sig && sig._spr > 0 ? sig._spr : null;
  if (spr == null || !(hdr.recordsRead > 0) || !(hdr.recDurSec > 0)) return { exact: false, bucket: 'header-count-unreadable' };
  const headerFs = spr / hdr.recDurSec;
  if (Math.abs(res.fs - headerFs) > 1e-9 * headerFs) return { exact: false, bucket: 'sample-rate-mismatch', expect: headerFs, got: res.fs };
  const rt = res.recordTime;
  const on = hdr.recordOnsets;
  let expect = hdr.recordsRead * spr;
  if (rt && rt.placed === 'onsets' && rt.gapCount > 0) {
    if (!Array.isArray(on) || on.length !== hdr.recordsRead || !Number.isFinite(on[0]) || !Number.isFinite(on[on.length - 1])) return { exact: false, bucket: 'header-onsets-unreadable' };
    expect = Math.round((on[on.length - 1] - on[0]) * headerFs) + spr;
  }
  if (n !== expect) return { exact: false, bucket: 'sample-count-mismatch', expect, got: n };
  if (res.t0Ms == null) return { exact: false, bucket: 't0-unparseable:' + (res.t0Reason || 'unnamed') };
  return { exact: true, bucket: 'exact' };
}

export function poolScoreRecord(ctx, rec) {
  const bytes = readFileSync(rec.edf);
  /* ONE header read for the facts the ingest does not return (`recordsRead`, `recDurSec`), and then
     the ingest over the REAL bytes through the REAL module. The ingest is not handed the already
     parsed object: `opts.edf` is an injection seam, and injecting here would validate the seam
     instead of the path the app walks. */
  const hdr = ctx.CpapEdf.readEDF(toArrayBuffer(bytes));
  const res = ctx.EEGDSP.ingestEDF(toArrayBuffer(bytes), {});
  const ex = exactness(res, hdr);
  const lab = eegLabels((res && res.channels) || (hdr && hdr.signals ? Object.keys(hdr.signals) : []));
  const rail = res && res.ok ? ctx.EEGDSP.railRangeOf(res.samples, res) : null;
  const q = res && res.ok ? railCensus(res.samples, res.physMin, res.physMax, rail) : { nonFinite: 0, nonFiniteShare: null, atRail: null, railShare: null };
  return {
    id: rec.id,
    exact: ex.exact,
    bucket: ex.bucket,
    channel: (res && res.channel) || null,
    autoPickIsFirstOfSeveral: lab.nAlternatives > 0,
    nEegLabels: lab.hits.length,
    fs: res && res.ok ? res.fs : null,
    hours: res && res.ok && res.fs > 0 ? +(res.samples.length / res.fs / 3600).toFixed(4) : null,
    unit: (res && res.unit) || null,
    truncated: !!(res && res.truncated),
    t0Parsed: !!(res && res.t0Ms != null),
    offsetMin: res && res.ok ? res.offsetMin : null,
    nonFiniteShare: q.nonFiniteShare,
    railShare: q.railShare,
    railBasis: rail ? rail.basis : null
  };
}

export function liveStat(rows) {
  const all = (rows || []).filter((r) => r && !r.err);
  const threw = (rows || []).filter((r) => r && r.err);
  const n = all.length;
  const nExact = all.filter((r) => r.exact).length;
  const share = n ? +((100 * nExact) / n).toFixed(4) : null;
  /* A binomial half-width on the share, so the pool's early stop has something to read. At n < 5 it
     is `null` — a half-width over four records would be a number pretending to be a precision. */
  let hw = null;
  if (n >= 5 && share != null) {
    const p = nExact / n;
    hw = +(100 * 1.96 * Math.sqrt((p * (1 - p)) / n)).toFixed(4);
  }
  const det = [];
  const hist = (key) => {
    const m = new Map();
    for (const r of all) {
      const k = String(r[key]);
      m.set(k, (m.get(k) || 0) + 1); // absence-ok: a tally seeds at a counted zero — an unseen key has no prior count, and 0 here is the start of counting, never an unmeasured value
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  };
  if (n) {
    det.push('exact ingests: ' + nExact + '/' + n);
    const bad = hist('bucket').filter(([k]) => k !== 'exact');
    if (bad.length) det.push('NOT exact, by reason: ' + bad.map(([k, c]) => k + ' ' + c).join(' · '));
    det.push(
      'channel the auto-pick took: ' +
        hist('channel')
          .map(([k, c]) => k + ' ' + c)
          .join(' · ')
    );
    const ordered = all.filter((r) => r.autoPickIsFirstOfSeveral).length;
    det.push('records where the header ORDER decided the derivation (>1 EEG label): ' + ordered + '/' + n);
    det.push(
      'fs, Hz: ' +
        hist('fs')
          .map(([k, c]) => k + ' ' + c)
          .join(' · ') +
        '   unit: ' +
        hist('unit')
          .map(([k, c]) => k + ' ' + c)
          .join(' · ')
    );
    det.push('header stamp parsed: ' + all.filter((r) => r.t0Parsed).length + '/' + n + '   offsetMin non-null: ' + all.filter((r) => r.offsetMin != null).length + '/' + n);
    det.push('truncated final record (tolerated): ' + all.filter((r) => r.truncated).length + '/' + n);
    det.push('analysable hours per record, median: ' + median(all.map((r) => r.hours)));
    det.push('non-finite samples, median share: ' + median(all.map((r) => r.nonFiniteShare)) + ' %   at a declared rail, median share: ' + median(all.map((r) => r.railShare)) + ' %');
    const noRail = all.filter((r) => r.railShare == null).length;
    const scaled = all.filter((r) => r.railBasis && r.railBasis !== 'declared').length;
    if (scaled) det.push('records whose samples go past the declared range, so that range is a scale: ' + scaled + ' of ' + all.length);
    if (noRail) det.push(noRail + ' record(s) declare no physical bounds, so their rail share is null and not 0');
  }
  if (threw.length) det.push('THREW rather than refusing by name: ' + threw.length + ' record(s) — the ingest contract forbids this');
  return { label: 'share of records the EEG ingest read EXACTLY (ok + fs + header sample count + parsed stamp), %', value: share, halfWidth: hw, n, detail: det };
}

export const CRITERION = Object.freeze({ name: 'eeg_ingest_exact_share', threshold: EXACT_SHARE_MIN, unit: '%', direction: 'gte' });

export function verdict(stat, rows) {
  const all = (rows || []).filter((r) => r && !r.err);
  const threw = (rows || []).filter((r) => r && r.err).length;
  if (!all.length && !threw) return { status: 'NOT_RUN', reason: 'no record scored — nothing was examined' };
  if (threw)
    return {
      status: 'FAIL',
      reason:
        threw +
        ' record(s) THREW instead of returning a named refusal. `ingestEDF` declares no silent fallback, so an exception reaching the caller is the one outcome its contract forbids: one layer up it reads as "this file has no EEG"'
    };
  if (all.length < MIN_RECORDS) return { status: 'UNDERPOWERED', reason: 'scored ' + all.length + ' record(s), under the ' + MIN_RECORDS + '-record floor this band is stated over' };
  /* Shrike report 805 F2: a null statistic became 0 and printed `exact share 0 %` beside a result
     that read null. A null share decides nothing. */
  if (!stat || stat.value == null)
    return { status: 'UNKNOWN', reason: 'the exact share is null over ' + all.length + ' scored record(s), so there is no number to hold against the ' + EXACT_SHARE_MIN + ' % band' };
  const share = stat.value;
  if (share >= EXACT_SHARE_MIN) return { status: 'PASS', reason: null };
  const m = new Map();
  for (const r of all) {
    if (!r.exact) m.set(r.bucket, (m.get(r.bucket) || 0) + 1); // absence-ok: a tally seeds at a counted zero
  }
  const top = [...m.entries()].sort((a, b) => b[1] - a[1])[0] || ['unnamed', 0];
  return {
    status: 'FAIL',
    reason: 'exact share ' + share + ' % is under the pre-stated ' + EXACT_SHARE_MIN + ' %; the dominant shortfall is `' + top[0] + '` on ' + top[1] + ' of ' + all.length + ' record(s)'
  };
}

/* THE COMMITTED ARTIFACT, and the only thing that leaves `.cache/`. It reduces the pool's per-record
   rows to POOLED figures and NOTHING KEYED TO A NIGHT — no id, no date, no duration of any one
   record. That is the owner's standing NSRR ruling, and it is a PURE function so the selftest can
   enforce it rather than trust it: a planted row id must not appear anywhere in the serialised
   output. Every value below is a count over records, a share, a median or a label histogram. */
export function poolSummary(rows, src) {
  const stat = liveStat(rows);
  const v = verdict(stat, rows);
  const all = (rows || []).filter((r) => r && !r.err);
  const tally = (key) => {
    const m = {};
    for (const r of all) m[String(r[key])] = (m[String(r[key])] || 0) + 1; // absence-ok: a tally seeds at a counted zero, as above
    return m;
  };
  return {
    schema: 'tepna.pooled/1',
    study: 'eeg-ingest-nsrr-shhs1',
    note: 'POOLED ONLY — per the owner\u2019s standing NSRR ruling no per-night value appears here or in the repository. The per-record rows stay in the pool cache named under `source.rowsFile`.',
    source: { rowsFile: src || null, scorer: 'tools/nsrr-eeg-ingest.mjs', pool: 'tools/nsrr-score-pool.mjs' },
    criterion: CRITERION,
    status: v.status,
    reason: v.reason,
    population: { scored: all.length, threw: (rows || []).length - all.length },
    result: { exactShare: stat.value, halfWidth: stat.halfWidth, n: stat.n, label: stat.label },
    pooled: {
      byBucket: tally('bucket'),
      byChannel: tally('channel'),
      byFsHz: tally('fs'),
      byUnit: tally('unit'),
      orderDecidedDerivation: all.filter((r) => r.autoPickIsFirstOfSeveral).length,
      /* FLAT, and deliberately so: a `CLAIM … FROM <path>#<pointer>` pointer may not carry a
         parenthesis, and the label this counts against is spelled `EEG(sec)` in the corpus. A brief
         header that wants this number needs a pointer it can write. */
      primaryEegLabelPicks: all.filter((r) => r.channel === 'EEG').length,
      headerStampParsed: all.filter((r) => r.t0Parsed).length,
      offsetMinNonNull: all.filter((r) => r.offsetMin != null).length,
      truncatedTolerated: all.filter((r) => r.truncated).length,
      hoursMedian: median(all.map((r) => r.hours)),
      nonFiniteShareMedianPct: median(all.map((r) => r.nonFiniteShare)),
      railShareMedianPct: median(all.map((r) => r.railShare)),
      railShareAbsentCount: all.filter((r) => r.railShare == null).length
    },
    detail: stat.detail
  };
}

function selftest() {
  let good = 0,
    bad = 0;
  const A = (m, c) => {
    if (c) good++;
    else {
      bad++;
      console.log('  ✗ ' + m);
    }
  };

  /* THE REALM — named, because `ingestEDF` answers `edf-reader-absent` rather than throwing when the
     reader is missing, so a broken realm would read as a corpus with no EEG. */
  const ctx = makeRealm();
  A('realm: EEGDSP.ingestEDF loaded', typeof ctx.EEGDSP.ingestEDF === 'function');
  A('realm: CpapEdf.readEDF loaded', typeof ctx.CpapEdf.readEDF === 'function');
  A('realm: the stage modules load beside the DSP', !!ctx.EEGSTAGE && !!ctx.EEGFEAT);

  /* EXACTNESS — each of the four parts planted alone, so the test says WHICH one a failure is. */
  const hdr = { recordsRead: 100, recDurSec: 30, signals: { EEG: { _spr: 3750 } } };
  const okRes = { ok: true, channel: 'EEG', fs: 125, samples: new Float64Array(100 * 125 * 30), t0Ms: 473464800000 };
  A('exactness: a record meeting all four parts is exact', exactness(okRes, hdr).exact === true);
  A('exactness: a refusal is named by its reason', exactness({ ok: false, reason: 'no-eeg-channel' }, hdr).bucket === 'refused:no-eeg-channel');
  A('exactness: fs null (no periodic sampling) is not exact', exactness({ ok: true, fs: null, samples: new Float64Array(10), t0Ms: 1 }, hdr).bucket === 'no-sample-rate');
  A(
    'exactness: ONE sample short of the header count is caught',
    exactness({ ok: true, channel: 'EEG', fs: 125, samples: new Float64Array(100 * 125 * 30 - 1), t0Ms: 1 }, hdr).bucket === 'sample-count-mismatch'
  );
  A('exactness: a whole missing record is caught', exactness({ ok: true, channel: 'EEG', fs: 125, samples: new Float64Array(99 * 125 * 30), t0Ms: 1 }, hdr).bucket === 'sample-count-mismatch');
  A(
    'exactness: an unparseable header stamp is inexact and names its reason, not excused as honest null',
    exactness({ ok: true, channel: 'EEG', fs: 125, samples: new Float64Array(100 * 125 * 30), t0Ms: null, t0Reason: 'edf-header-stamp-unparseable' }, hdr).bucket ===
      't0-unparseable:edf-header-stamp-unparseable'
  );
  A('exactness: an unreadable header count decides nothing silently', exactness(okRes, { recordsRead: null, recDurSec: null }).bucket === 'header-count-unreadable');
  /* Shrike report 805 F1 */
  A('exactness: a channel with no header samples-per-record is unreadable, never exact', exactness(okRes, { recordsRead: 100, recDurSec: 30, signals: {} }).bucket === 'header-count-unreadable');
  A('exactness: an ingest rate that disagrees with the header is caught', exactness({ ...okRes, fs: 128, samples: new Float64Array(100 * 128 * 30) }, hdr).bucket === 'sample-rate-mismatch');
  const onsets = Array.from({ length: 100 }, (_, r) => r * 30 + (r >= 50 ? 60 : 0));
  const hdrD = { ...hdr, recordOnsets: onsets };
  const placedRes = { ...okRes, samples: new Float64Array(100 * 3750 + 60 * 125), recordTime: { placed: 'onsets', gapCount: 1, gapSec: 60 } };
  A('exactness: an EDF+D night placed by its onsets is exact at its onset span', exactness(placedRes, hdrD).exact === true, JSON.stringify(exactness(placedRes, hdrD)));
  A('exactness: CONTROL · a placed night one sample short is caught', exactness({ ...placedRes, samples: new Float64Array(100 * 3750 + 60 * 125 - 1) }, hdrD).bucket === 'sample-count-mismatch');
  A('exactness: a placed night with no readable onsets is named', exactness(placedRes, hdr).bucket === 'header-onsets-unreadable');

  /* THE AUTO-PICK — the SHHS1 header order, which is the finding this run produced. */
  const shhs = ['SaO2', 'H.R.', 'EEG(sec)', 'ECG', 'EMG', 'EOG(L)', 'EOG(R)', 'EEG', 'THOR RES', 'ABDO RES', 'POSITION', 'LIGHT', 'NEW AIR', 'OX stat'];
  A('auto-pick: SHHS1 order makes the pick the SECONDARY derivation', eegLabels(shhs).picked === 'EEG(sec)');
  A('auto-pick: both EEG labels are seen, so the order is known to have decided', eegLabels(shhs).nAlternatives === 1);
  A('auto-pick: a single-EEG header has no alternative', eegLabels(['SaO2', 'C4-A1']).nAlternatives === 0 && eegLabels(['SaO2', 'C4-A1']).picked === 'C4-A1');
  A('auto-pick: a header with no EEG label picks nothing rather than guessing', eegLabels(['SaO2', 'ECG']).picked === null);

  /* §∅ — the rail census. A rail that was not declared is null, never 0. */
  const r1 = railCensus(new Float64Array([0, 10, 125, -125, 5]), -125, 125);
  A('rail: samples AT a declared bound are counted', r1.atRail === 2);
  A('rail: a declared-rail share is a share of all samples', r1.railShare === +((100 * 2) / 5).toFixed(6));
  const past = railCensus(new Float64Array([60, -70, 120, 10, -5]), -50, 50);
  A('rail: a sample past a declared bound is signal, not a rail sample', past.atRail === 0 && past.railShare === 0);
  const scale = { physMin: -50, physMax: 50, storedMin: -1758, storedMax: 1757 };
  const loud = new Float64Array([60, -70, 120, 1757, -5, -5.5]);
  const eng = ctx.EEGDSP.railRangeOf(loud, scale);
  A('rail: the engine answers the stored full scale for a range its samples go past', eng.basis === 'stored-full-scale');
  A('rail: …and a clip at that full scale is counted', railCensus(loud, -50, 50, eng).atRail === 1);
  const none = ctx.EEGDSP.railRangeOf(loud, { physMin: -50, physMax: 50 });
  A('rail: …and with no stored range the share is null, never 0 (§∅)', railCensus(loud, -50, 50, none).railShare === null);
  const r2 = railCensus(new Float64Array([0, 1, 2]), null, null);
  A('rail: NO declared bounds ⇒ railShare null, never 0 (§∅)', r2.railShare === null && r2.atRail === null);
  const r3 = railCensus(new Float64Array([0, NaN, 1, NaN]), -1, 1);
  A('rail: non-finite samples are counted as absence, not as in-range', r3.nonFinite === 2 && r3.nonFiniteShare === 50);
  /* [0, NaN, 1, NaN] against rails -1..1: the two non-finite samples are counted as absence and
     `continue` before the rail test, the sample at 1 is AT the upper bound, and 0 is inside it. */
  A('rail: a non-finite sample is never counted at a rail', r3.atRail === 1);

  /* THE STATISTIC and THE BAND. */
  const mk = (exact, bucket) => ({
    exact,
    bucket,
    channel: 'EEG(sec)',
    autoPickIsFirstOfSeveral: true,
    nEegLabels: 2,
    fs: 125,
    hours: 9,
    unit: 'uV',
    truncated: false,
    t0Parsed: exact,
    nonFiniteShare: 0,
    railShare: 0.1
  });
  const allOk = Array.from({ length: 120 }, () => mk(true, 'exact'));
  A('liveStat: all exact ⇒ 100 %', liveStat(allOk).value === 100);
  A('liveStat: publishes a binomial half-width once n>=5', liveStat(allOk.slice(0, 5)).halfWidth != null);
  A('liveStat: no half-width at n<5 — a precision over four records is a pretence', liveStat(allOk.slice(0, 4)).halfWidth === null);
  A('verdict: 100 % over the floor is PASS', verdict(liveStat(allOk), allOk).status === 'PASS');
  const mixed = allOk.slice(0, 118).concat([mk(false, 'refused:no-eeg-channel'), mk(false, 'refused:no-eeg-channel')]);
  const vm2 = verdict(liveStat(mixed), mixed);
  A('verdict: 118/120 = 98.33 % is under the band ⇒ FAIL', vm2.status === 'FAIL');
  A('verdict: a FAIL names the dominant bucket and its count', /no-eeg-channel/.test(vm2.reason) && /2 of 120/.test(vm2.reason));
  A('verdict: under the record floor is UNDERPOWERED, not a PASS on a thin pool', verdict(liveStat(allOk.slice(0, 99)), allOk.slice(0, 99)).status === 'UNDERPOWERED');
  A('verdict: no record at all is NOT_RUN', verdict(liveStat([]), []).status === 'NOT_RUN');
  /* Shrike report 805 F2: a null share is UNKNOWN, never a FAIL that prints 0 % */
  const vNull = verdict({ value: null }, allOk);
  A('verdict: a null exact share is UNKNOWN and never prints 0 %', vNull.status === 'UNKNOWN' && !/ 0 %/.test(vNull.reason), vNull.status + ' ' + vNull.reason);
  const withThrow = allOk.concat([{ err: 'boom' }]);
  const vt = verdict(liveStat(withThrow), withThrow);
  A('verdict: a THROW is a FAIL whatever the share — the contract forbids it', vt.status === 'FAIL' && /THREW|forbids/.test(vt.reason));
  A(
    'liveStat: a throw is reported rather than dropped',
    liveStat(withThrow).detail.some((d) => /THREW/.test(d))
  );
  A(
    'liveStat: the detail names the order-decided derivation count',
    liveStat(allOk).detail.some((d) => /header ORDER decided/.test(d))
  );
  /* THE POOLED ARTIFACT CARRIES NO NIGHT. The ruling is enforced, not trusted: a planted id that is
     unmistakable in a serialised blob must not survive the reduction. */
  const idRows = allOk.map((r, k) => ({ ...r, id: 'shhs1-90000' + k }));
  const blob = JSON.stringify(poolSummary(idRows, '/cache/rows.json'));
  A('pooled: no record id survives the reduction', !/shhs1-9000/.test(blob));
  A('pooled: the committed artifact names its schema and its study', poolSummary(idRows, null).schema === 'tepna.pooled/1' && poolSummary(idRows, null).study === 'eeg-ingest-nsrr-shhs1');
  A("pooled: the status and reason are the scorer's own verdict", poolSummary(idRows, null).status === 'PASS');
  A('pooled: the shortfall buckets are carried as counts', poolSummary(mixed, null).pooled.byBucket['refused:no-eeg-channel'] === 2);
  A(
    'pooled: the primary `EEG` label pick count is flat, so a CLAIM pointer can reach it',
    poolSummary(
      allOk.concat([mk(true, 'exact')]).map((r, k) => (k === 0 ? { ...r, channel: 'EEG' } : r)),
      null
    ).pooled.primaryEegLabelPicks === 1
  );
  A('pooled: a thrown record is counted in the population and not hidden', poolSummary(withThrow, null).population.threw === 1);

  A('criterion: the band is pre-stated as a gte share', CRITERION.direction === 'gte' && CRITERION.threshold === EXACT_SHARE_MIN && CRITERION.unit === '%');

  /* Read from the source: a spawn needs a planted pool file, and this scorer writes none. */
  A('pooled: the exit code is the pooled status', /exitFor\(summary\.status, \{ couldNotLook: true \}\)/.test(readFileSync(fileURLToPath(import.meta.url), 'utf8')));

  console.log('\n' + (bad ? '✗ ' + bad + ' failed' : '✓ all ' + good + ' assertions passed'));
  return bad ? 1 : 0;
}

/* The rows `--verdict-sample` decides over: SYNTHETIC and named as such, so the printed object proves
   the emitter's SHAPE and never claims a corpus result. Twelve exact records, which is under the
   100-record floor, so the sample's own status is UNDERPOWERED — honest for rows nobody measured. */
export function sampleRows(n) {
  return Array.from({ length: n }, () => ({
    exact: true,
    bucket: 'exact',
    channel: 'EEG(sec)',
    autoPickIsFirstOfSeveral: true,
    nEegLabels: 2,
    fs: 125,
    hours: 8.76,
    unit: 'uV',
    truncated: false,
    t0Parsed: true,
    offsetMin: null,
    nonFiniteShare: 0,
    railShare: 0.66
  }));
}

const IS_CLI = isCliEntry(import.meta.url);
if (IS_CLI) {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, { boolean: ['--selftest', '--verdict-sample'], valued: ['--pooled'] }, { tool: 'nsrr-eeg-ingest' });
  const pooledAt = argv.indexOf('--pooled');
  if (pooledAt >= 0) {
    const src = argv[pooledAt + 1];
    if (!src || !existsSync(src)) {
      console.error('✕ --pooled needs the path of the pool results file written by nsrr-score-pool.mjs --out');
      process.exit(2);
    }
    const parsed = JSON.parse(readFileSync(src, 'utf8'));
    const rows = Array.isArray(parsed) ? parsed : parsed.records || parsed.rows || [];
    if (!rows.length) {
      console.error('✕ --pooled: ' + src + ' holds no scored record, so there is nothing to pool');
      process.exit(2);
    }
    const summary = poolSummary(rows, src);
    console.log(JSON.stringify(summary, null, 1));
    process.exit(exitFor(summary.status, { couldNotLook: true }));
  }
  if (argv.includes('--verdict-sample')) {
    /* THE OBJECT ALONE ON STDOUT — the adoption check parses this, so not one human line may join it.
       Dynamic import, CLI-only: a pool worker importing this scorer must never pull the pool in again. */
    const pool = await import('./nsrr-score-pool.mjs');
    const rows = sampleRows(12);
    console.log(
      JSON.stringify(
        pool.poolVerdict(
          { CRITERION, verdict, liveStat },
          liveStat(rows),
          rows,
          { total: 12 },
          { scorerSpec: './nsrr-eeg-ingest.mjs', commit: null, commitReason: '--verdict-sample: synthetic rows, no code identity claimed', at: '2026-11-30T00:00:00Z' }
        ),
        null,
        1
      )
    );
    process.exit(0);
  }
  process.exit(selftest());
}
