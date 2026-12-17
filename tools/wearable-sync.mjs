#!/usr/bin/env node
// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
//
// WRITE-ROOT READING (brief WRITE-ROOT-ADOPTION-2026-11-03 §3, `pending` row 2026-12-17). The run
// writes only to the path that the caller gives to `--json`, and `--selftest` writes under
// `os.tmpdir()`. No default lands in a checkout. The row stays pending, as the brief asks.
/* ── wearable-sync — ARE THE WEARABLES ON THE SAME TIMELINE? ──────────────────
   Every clock tool in this repo measures a wearable against the CPAP. None
   compared the wearables with EACH OTHER, and all of them assumed they agreed.
   Measured, they do not: the H10 and the Verity sit ~3.3 s apart on 24 of 24
   phone-captured nights (median 3.3 s, NOT ONE inside 1 s) and ~0.2 s apart on
   all 6 nights captured by the vigil box. A systematic bias that survived months
   because no code ever made the comparison.

   Two accelerometers strapped to one body see the same turn at the same instant —
   physics, no physiology in between — so ACC-vs-ACC is the only contrast that can
   check this on EVERY night, rather than on the 8 of 31 where the sparse
   `movement_onset` event channel happened to clear its null.

   The estimator is `IntegratorDSP.alignEnvelopes` (gated: `integrator-dsp ·
   acc-align`), which reports a constant offset AND clock drift in ppm from
   windowed normalized cross-correlation — the published practice, cited in the
   module. This tool only finds files, parses them and prints.

   USAGE
     node tools/wearable-sync.mjs --src <capture dir> [--night YYYY-MM-DD]
                                  [--window 600] [--hop 300] [--max-lag 30]
                                  [--fs 10] [--json out.json] [--skip-existing]

   RUN IT DAILY, NOT IN BATCHES. A whole-corpus sweep is ~1-2 min per night, so 30
   nights is half an hour and a month of backlog is an afternoon — the work grows
   faster than anyone wants to wait for it, and an unmeasured night is
   indistinguishable from a synchronised one until someone looks. One night costs
   ~1-2 min:
     node tools/wearable-sync.mjs --src <captures> --night $(date +%F) \
          --json wearable-sync.json --skip-existing
   `--skip-existing` reads the ledger back and re-measures only what is missing, so
   the same command is safe to run on a timer and cheap to re-run after a failure.
   `--fs 4` costs ~6x less than the 10 Hz default and still resolves the offsets
   seen on this corpus (0.1-4.9 s); 10 Hz is for when the answer is near zero.

   A night is REPORTED WITH ITS REASON when it cannot be measured — a quiet night
   with no shared movement is a real outcome, not an error, and printing nothing
   would let an unmeasured night pass as a synchronised one. */
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync, openSync, readSync, closeSync, fstatSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { populationVerdict, snapshotEntries } from './corpus-scope-core.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const SRC = opt('--src', null);
const ONLY = opt('--night', null);
const FS_HZ = parseFloat(opt('--fs', '10'));
const WIN = parseFloat(opt('--window', '600'));
const HOP = parseFloat(opt('--hop', '300'));
const MAXLAG = parseFloat(opt('--max-lag', '30'));
const JSON_OUT = opt('--json', null);
const SKIP_EXISTING = argv.includes('--skip-existing');
const SELFTEST = argv.includes('--selftest');
const SAMPLE_AT = '2026-10-28T00:00:00Z';

/* THE ADOPTION SAMPLE prints the object ALONE, because `verdict-adoption` parses this stdout as
   JSON — the ordinary run prints the same object after a human line, which is right for a reader
   and unparseable for the checker. The names are synthetic and no commit identity is claimed, which
   is what `commitReason` says rather than a sha that would imply the sample was measured. */
/* THE SAMPLE LIVES IN A HELPER, and that placement is the assertion. `corpus-reads.mjs` blanks a
   body named `verdictSample` before it classifies the tool, so the clearance comes off the REAL
   walk below — a sample at top level would have this tool read as reporting a population over
   names no run enumerates. */
function verdictSample() {
  const sampleCaptureFiles = () => ['2026-07-21/Polar_H10_02849638_20260721194715_ACC.txt', '2026-07-21/Polar_VeritySense_0C301E3F_20260721194615_ACC.txt'];
  const snap = snapshotEntries('(sample)', { list: sampleCaptureFiles, unit: 'files', at: SAMPLE_AT });
  return populationVerdict(snap, snap, {
    tool: 'tools/wearable-sync.mjs',
    evidence: ['tools/wearable-sync.mjs'],
    at: SAMPLE_AT,
    commitReason: '--verdict-sample: synthetic files names, no code identity claimed'
  });
}
/* The object ALONE on stdout, because `verdict-adoption` parses it as JSON; the ordinary run prints
   the same object after a human line, which is right for a reader and unparseable for the checker. */
if (argv.includes('--verdict-sample')) {
  console.log(JSON.stringify(verdictSample()));
  process.exit(0);
}

/* `--selftest` reads fixtures it writes itself, so it owes no `--src`. The guard still refuses an
   ordinary run with no corpus, which is the case it exists for. */
if (!SELFTEST && (!SRC || !existsSync(SRC))) {
  console.error('wearable-sync: --src <capture dir> is required and must exist');
  process.exit(2);
}

/* The DSP is loaded into a plain context the same way every other analysis tool in
   this repo does it, so the gated implementation runs — not a copy of it. */
const ctx = { console, Math, Date, JSON, isFinite, parseFloat, parseInt, Float64Array, Array, Object, String, Number, setTimeout };
ctx.window = ctx;
ctx.self = ctx;
ctx.globalThis = ctx;
createContext(ctx);
for (const f of ['clock.js', 'kernel-constants.js', 'dex-export.js', 'integrator-dsp.js']) runInContext(readFileSync(join(ROOT, f), 'utf8'), ctx, { filename: f });
const DSP = ctx.IntegratorDSP;

/* TWO vendor timestamp layouts live in this corpus — `YYYYMMDDHHMMSS_ACC` (box)
   and `YYYYMMDD_HHMMSS_ACC` (phone). A regex that matched only the first silently
   skipped every pre-box night while reporting a clean run over the rest, which is
   how a 24-night blind spot looks from the outside. Both are matched explicitly,
   per the Clock Contract's "explicit vendor formats by regex" rule. */
const STAMP = /_(\d{8}_?\d{6})_ACC/;
/* THE FILENAME STAMP HAS ONE OWNER — `DexClock.fileStamp` (clock.js:255; Clock Contract §4, anchor
   source 2), off the realm above. The regex still decides WHICH field is the stamp, over both
   layouts; the slices that stood here fed a bare `Date.UTC`, which rolls an out-of-range component
   onto a real instant instead of refusing, so a month-13 stamp anchored a night in the following
   February. The owner range-validates the components and requires a year in [1990, 2099].
   TWO ANSWERS, NOT ONE: `null` is a name that carries no stamp field at all — not a capture, and
   silent, as it always was — while `false` is a stamp field the owner refused, which the walk below
   counts and names (§∅). */
const CK = ctx.DexClock;
if (!CK || typeof CK.fileStamp !== 'function') throw new Error('wearable-sync: DexClock.fileStamp did not load into the realm');
/* "NOTHING NEW" IS A SUCCESS ONLY OVER A WALK THAT FOUND CAPTURES (Shrike 747 S1). An empty `--src`
   beside one confident ledger row printed its own NOT_RUN population and then exited 0, so the daily
   timer read a source it never saw as up to date. A run that re-finds no ACC capture has measured
   nothing, and that is a failure of the source, not a quiet day. */
function captureEntries(entries) {
  return entries.filter((e) => stampMs(e.name) !== null);
}
function nothingNewExit(f) {
  if (!f.done) return { code: 1, reason: null }; // the existing "no paired night" path
  if (!f.captures || !f.nights)
    return {
      code: 1,
      reason: `the walk found ${f.captures} ACC capture file(s) in ${f.nights} night(s), so the ${f.done} night(s) in the ledger were not re-found — this run measured nothing`
    };
  return { code: 0, reason: null };
}
const stampMs = (f) => {
  const m = STAMP.exec(f);
  if (!m) return null;
  return CK.fileStamp(m[1])?.tMs ?? false;
};
const IS_H10 = /^Polar_H10_.*_ACC\.txt$/;
const IS_VER = /^Polar_(Sense|VeritySense)_.*_ACC\.txt$/;
// The evening owns the night: a file starting before noon belongs to the previous date.
const nightOf = (ms) => new Date(new Date(ms).getUTCHours() < 12 ? ms - 86400000 : ms).toISOString().slice(0, 10);

const ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/;
/* THE FIRST DATA ROW OWNS THE START — THE NAME CARRIES THE SESSION'S.
   `stampMs` above reads the filename stamp, which the capture writer sets when the SESSION opens.
   A stream that bonds late opens after it. Board #373 measured the gap over the whole capture tree:
   the first data row of 8077 of 8077 files carries a parseable host stamp, 101 files disagree with
   their own name by over 5 min, and the worst sits 18.7 h out. The grid then drops every row outside
   `[t0, t0 + 12 h]` BY THE ROW'S OWN TIME, so a stream that opened 12 h after its session stamp lost
   all of its rows, and one that opened late lost its tail by the same gap. Row
   `2026-10-28-wearable-sync-anchors-its-window-at-the-session-stamp`; same repair as
   `tools/trio-anchor.mjs` and `sensor-trio-night.js` made for their own consumers.
   THE READ IS BOUNDED to the first 64 KiB, not the file: the window needs ONE row and an ACC file
   runs to hundreds of MiB, so a whole second pass over the corpus is the cost the row warned about.
   A final line the read may have cut is dropped rather than parsed. A head that carries no parseable
   row returns null, which the caller names rather than replacing with a number (§∅). */
const HEAD_BYTES = 65536;
const firstRowMs = (path) => {
  let fd = null;
  try {
    fd = openSync(path, 'r');
    const buf = Buffer.allocUnsafe(HEAD_BYTES);
    const n = readSync(fd, buf, 0, HEAD_BYTES, 0);
    if (!n) return null;
    const lines = buf.toString('utf8', 0, n).split('\n');
    if (n === HEAD_BYTES) lines.pop();
    for (let i = 1; i < lines.length; i++) {
      const c = lines[i].split(';');
      if (c.length < 4) continue;
      if (!ISO.test(String(c[0]).trim())) continue;
      const t = CK.parseTimestamp(String(c[0]).trim());
      if (t && isFinite(t.tMs)) return t.tMs;
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {}
    }
  }
};
/* THE NIGHT BUCKET READS THE FIRST DATA ROW — THE NAME CARRIES THE SESSION'S HOUR.
   `nightOf(stampMs(name))` filed every file under the night its FILENAME stamp fell in, and the
   capture writer sets that stamp when the SESSION opens, before the stream bonds. A stream that
   opened across the noon fold therefore landed in the wrong night and met the wrong peer there.
   Measured 2026-10-30 over 981 ACC files: 4 files change bucket, 101 names disagree with their own
   first row by over 5 min, 16 by over 1 h, and the worst sits 18.7 h out. Row
   `2026-10-30-the-wearable-sync-night-bucket-keys-on-the-filename-stamp`; `tools/trio-anchor.mjs`
   (box side) and `sensor-trio-night.js` (browser side) made this repair for their own folds.
   THE NAME STAYS THE NAMED FALLBACK: a file whose head carries no parseable row keeps its filename
   stamp, exactly as `startOf` keeps it for the window, and the walk counts each source (§∅). */
const bucketOf = (nameMs, path, readFirstRow) => {
  const r = readFirstRow(path);
  if (r === null || !isFinite(r)) return { key: nightOf(nameMs), on: 'name' };
  return { key: nightOf(r), on: 'row' };
};
/* ONE BOUNDED READ PER FILE. The bucket walk reads every candidate file's head and `startOf` reads
   the chosen night's heads again, so each path's answer is memoised. `null` is a cached ANSWER here
   rather than a miss — membership decides, never the value, so an unreadable head is read once. */
const memoRead = (read) => {
  const seen = new Map();
  return (p) => {
    if (!seen.has(p)) seen.set(p, read(p));
    return seen.get(p);
  };
};
const firstRowCached = memoRead(firstRowMs);
/* ONE SIDE'S START, AND WHAT IT ANCHORED ON. The start is the EARLIEST first-row stamp among the
   side's files. A file whose head carries no parseable row KEEPS ITS FILENAME STAMP and is counted:
   dropping it would shrink the window silently, and substituting a zero or a default is the bug this
   repo calls ∅. The caller prints both counts, so a night anchored on a name says so. */
const startOf = (list, readFirstRow) => {
  let t = Number.POSITIVE_INFINITY;
  let onRow = 0;
  let onName = 0;
  for (const f of list) {
    const r = readFirstRow(f.path);
    if (r === null || !isFinite(r)) {
      onName++;
      if (isFinite(f.t) && f.t < t) t = f.t;
      continue;
    }
    onRow++;
    if (r < t) t = r;
  }
  return { t: isFinite(t) ? t : null, onRow, onName };
};
/* THE LAST DATA ROW OWNS THE END — THE LENGTH WAS A CONSTANT.
   `windowFor` ran 12 h from `t0` whatever the streams did, so a night that overlapped for longer lost
   the remainder to the LENGTH alone, with the anchor already right. Measured 2026-10-30 over 981 ACC
   files and 88 two-device nights: the 2026-07-26 night's two streams overlap for 14.5 h and the
   2026-08-02 night's for 19.6 h, so those two lose 17 % and 39 % of their mutual overlap, while the
   other 86 overlap for under 12 h and never felt it. Row
   `2026-10-30-the-wearable-sync-motion-window-is-a-fixed-twelve-hours`.
   THE READ IS BOUNDED to the LAST 64 KiB, for the same reason `firstRowMs` bounds its head: the
   window needs one row and an ACC file runs to hundreds of MiB. The first line of a tail that did not
   start at byte 0 may be a CUT row, so it is dropped rather than parsed. A tail carrying no parseable
   row returns null, which the caller names rather than replacing with a number (§∅). */
const lastRowMs = (path) => {
  let fd = null;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    if (!size) return null;
    const from = Math.max(0, size - HEAD_BYTES);
    const buf = Buffer.allocUnsafe(Math.min(HEAD_BYTES, size));
    const n = readSync(fd, buf, 0, buf.length, from);
    if (!n) return null;
    const lines = buf.toString('utf8', 0, n).split('\n');
    if (from > 0) lines.shift();
    for (let i = lines.length - 1; i >= 0; i--) {
      const c = lines[i].split(';');
      if (c.length < 4) continue;
      if (!ISO.test(String(c[0]).trim())) continue;
      const t = CK.parseTimestamp(String(c[0]).trim());
      if (t && isFinite(t.tMs)) return t.tMs;
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {}
    }
  }
};
/* ONE SIDE'S END. The end is the LATEST last-row stamp among the side's files.
   THE ASYMMETRY WITH `startOf` IS DELIBERATE: a filename stamp carries the session's OPEN, so it can
   stand in for a missing start and NEVER for a missing end. A file whose tail carries no parseable
   row therefore contributes nothing and is COUNTED, and a side where no file answers has NO end. */
const endOf = (list, readLastRow) => {
  let t = Number.NEGATIVE_INFINITY;
  let onRow = 0;
  let noRow = 0;
  for (const f of list) {
    const r = readLastRow(f.path);
    if (r === null || !isFinite(r)) {
      noRow++;
      continue;
    }
    onRow++;
    if (r > t) t = r;
  }
  return { t: isFinite(t) ? t : null, onRow, noRow };
};
/* THE WINDOW RUNS FROM WHERE BOTH STREAMS ARE LIVE TO WHERE THE FIRST ONE STOPS, capped.
   `t0` is the LATER of the two starts and `t1` the EARLIER of the two ends, so the window is the
   streams' mutual overlap by their own rows. The cap is the night bucket's width, so one window can
   never span two nights, and `endOn` says which term bound it. Without `readLastRow` the old constant
   length still applies, and says so — a caller that cannot read an end gets no invented one (§∅). */
const MAX_WINDOW_H = 24; // the night bucket's width — a window may not span two nights
const FALLBACK_WINDOW_H = 12; // the length this tool ran while the end was a constant
const windowFor = (h10, ver, readFirstRow, readLastRow = null) => {
  const a = startOf(h10, readFirstRow);
  const b = startOf(ver, readFirstRow);
  const counts = { onRow: a.onRow + b.onRow, onName: a.onName + b.onName };
  if (a.t === null || b.t === null) return { t0: null, t1: null, endOn: null, reason: 'no readable start on one of the streams', ...counts };
  const t0 = Math.max(a.t, b.t);
  if (!readLastRow) return { t0, t1: t0 + FALLBACK_WINDOW_H * 3600000, endOn: 'length', noEnd: 0, ...counts };
  const ea = endOf(h10, readLastRow);
  const eb = endOf(ver, readLastRow);
  const noEnd = ea.noRow + eb.noRow;
  if (ea.t === null || eb.t === null) return { t0, t1: t0 + FALLBACK_WINDOW_H * 3600000, endOn: 'length-no-readable-end', noEnd, ...counts };
  const mutual = Math.min(ea.t, eb.t);
  if (mutual <= t0) return { t0, t1: null, endOn: null, reason: 'the two streams do not overlap by their own rows', noEnd, ...counts };
  const cap = t0 + MAX_WINDOW_H * 3600000;
  return { t0, t1: Math.min(mutual, cap), endOn: mutual > cap ? 'cap' : 'rows', noEnd, ...counts };
};

if (SELFTEST) {
  let n = 0;
  const eq = (c, what) => {
    n++;
    if (!c) {
      console.error(`FAIL · ${what}`);
      process.exit(1);
    }
  };
  const dir = mkdtempSync(join(tmpdir(), 'wsync-selftest-'));
  const write = (name, body) => {
    const f = join(dir, name);
    writeFileSync(f, body);
    return f;
  };
  const HEAD = 'Phone timestamp;sensor timestamp [ns];X [mg];Y [mg];Z [mg]\n';
  const row = (iso) => `${iso};1000;10;20;30\n`;
  try {
    const fA = write('a.txt', HEAD + row('2026-07-21T22:10:00.000') + row('2026-07-21T22:10:01.000'));
    eq(firstRowMs(fA) === Date.UTC(2026, 6, 21, 22, 10, 0, 0), 'firstRowMs reads the first DATA row, never the header');

    const fB = write('b.txt', HEAD + 'not a stamp;1;2;3;4\n' + row('2026-07-21T23:00:00.000'));
    eq(firstRowMs(fB) === Date.UTC(2026, 6, 21, 23, 0, 0, 0), 'it walks past a row whose stamp field is not a time');

    const fC = write('c.txt', HEAD + 'x;y;z\n');
    eq(firstRowMs(fC) === null, 'a head with no parseable data row reads null, never a substituted number');
    eq(firstRowMs(join(dir, 'absent.txt')) === null, 'an unreadable file reads null rather than throwing');

    const fD = write('d.txt', HEAD + `${'#'.repeat(HEAD_BYTES)}\n` + row('2026-07-21T22:00:00.000'));
    eq(firstRowMs(fD) === null, 'the read is BOUNDED — a row past the 64 KiB head is not reached, and the bound reports null');

    /* THE ROW'S OWN FAILURE CASE. The Verity name stamp sits at 19:00 and its rows open at 07:05 the
       next morning, 12 h 5 min later. Anchored on the names the window is [19:00, 07:00] and every
       Verity row falls outside it; anchored on the rows it opens at 07:05 and keeps them. */
    const nameH = Date.UTC(2026, 6, 21, 19, 0, 0);
    const nameV = Date.UTC(2026, 6, 21, 19, 0, 0);
    const rowH = Date.UTC(2026, 6, 21, 19, 2, 0);
    const rowV = Date.UTC(2026, 6, 22, 7, 5, 0);
    const fH = write('h.txt', HEAD + row('2026-07-21T19:02:00.000'));
    const fV = write('v.txt', HEAD + row('2026-07-22T07:05:00.000'));
    const H = [{ path: fH, t: nameH }];
    const V = [{ path: fV, t: nameV }];
    const oldT0 = Math.max(Math.min(...H.map((x) => x.t)), Math.min(...V.map((x) => x.t)));
    eq(oldT0 === nameH, 'the name-stamp anchor opens at the session stamp');
    eq(rowV >= oldT0 + 12 * 3600000, 'and the late stream sits OUTSIDE the window it opened — the defect');
    const w = windowFor(H, V, firstRowMs);
    eq(w.t0 === rowV, 'the row anchor opens at the LATER of the two streams first rows');
    eq(rowV >= w.t0 && rowV < w.t1, 'so the late stream row now sits inside the window');
    eq(rowH < w.t0, 'and the early stream is bounded by the late one, which is what "both live" means');
    eq(w.onRow === 2 && w.onName === 0, 'both sides report anchoring on a row');

    const wFallback = windowFor([{ path: fC, t: nameH }], V, firstRowMs);
    eq(wFallback.onName === 1 && wFallback.onRow === 1, 'a file with no parseable row keeps its NAME stamp and is COUNTED');
    eq(wFallback.t0 === rowV, 'and it does not move a window the other side bounds');

    const wNone = windowFor([{ path: fC, t: Number.NaN }], V, firstRowMs);
    eq(wNone.t0 === null, 'a side with no readable start at all reads null, so the caller can refuse the night');

    /* ── THE NIGHT BUCKET (row 2026-10-30-the-wearable-sync-night-bucket-keys-on-the-filename-stamp) ──
       The fold sits at noon, so a name stamped before it and a first row after it name TWO nights. */
    const nameEarly = Date.UTC(2026, 6, 22, 11, 50, 0);
    const fLate = write('fold-late.txt', HEAD + row('2026-07-22T12:10:00.000'));
    const bLate = bucketOf(nameEarly, fLate, firstRowMs);
    eq(bLate.on === 'row' && bLate.key === '2026-07-22', 'the bucket keys on the first data row and NAMES that source');
    eq(nightOf(nameEarly) === '2026-07-21', 'while the filename stamp names the night before it — the defect');

    const nameLate = Date.UTC(2026, 6, 22, 12, 5, 0);
    const fEarly = write('fold-early.txt', HEAD + row('2026-07-22T11:40:00.000'));
    const bEarly = bucketOf(nameLate, fEarly, firstRowMs);
    eq(bEarly.key === '2026-07-21' && nightOf(nameLate) === '2026-07-22', 'and it folds the other way, where the row opened BEFORE the fold');

    const bName = bucketOf(nameEarly, fC, firstRowMs);
    eq(bName.on === 'name' && bName.key === nightOf(nameEarly), 'a head with no parseable row keeps its filename stamp and says which source answered (§∅)');

    let reads = 0;
    const counted = memoRead((pth) => {
      reads++;
      return firstRowMs(pth);
    });
    eq(counted(fC) === null && counted(fC) === null && reads === 1, 'a null first row is a cached ANSWER, so each path costs ONE bounded read');
    eq(counted(fA) === Date.UTC(2026, 6, 21, 22, 10, 0, 0) && reads === 2, 'and a second path is read on its own');

    /* ── THE WINDOW'S END (row 2026-10-30-the-wearable-sync-motion-window-is-a-fixed-twelve-hours) ──
       The length was a constant, so a night overlapping for longer lost the remainder with the anchor
       already right. The end now comes from the streams' own last rows, capped. */
    const span = (a, b) => HEAD + row(a) + row(b);
    eq(lastRowMs(write('e1.txt', span('2026-07-21T22:00:00.000', '2026-07-22T06:00:00.000'))) === Date.UTC(2026, 6, 22, 6, 0, 0), 'lastRowMs reads the LAST data row');
    eq(lastRowMs(write('e2.txt', HEAD + row('2026-07-21T22:00:00.000') + 'not a stamp;1;2;3;4\n')) === Date.UTC(2026, 6, 21, 22, 0, 0), 'it walks BACK past a row whose stamp field is not a time');
    eq(lastRowMs(join(dir, 'absent.txt')) === null, 'an unreadable file reads null rather than throwing');
    const fTail = write('e3.txt', HEAD + row('2026-07-21T22:00:00.000') + `${'#'.repeat(HEAD_BYTES)}\n`);
    eq(firstRowMs(fTail) !== null && lastRowMs(fTail) === null, 'the read is BOUNDED to the last 64 KiB — a start it can read and an end it cannot (§∅)');

    // the side's end is the LATEST of its files, mirroring startOf's earliest
    const eA = write('eA.txt', span('2026-07-21T22:00:00.000', '2026-07-22T04:00:00.000'));
    const eB = write('eB.txt', span('2026-07-22T04:00:00.000', '2026-07-22T09:00:00.000'));
    eq(
      endOf(
        [
          { path: eA, t: 0 },
          { path: eB, t: 0 }
        ],
        lastRowMs
      ).t === Date.UTC(2026, 6, 22, 9, 0, 0),
      'a side ends at the LATEST last row among its files'
    );
    eq(endOf([{ path: fTail, t: 0 }], lastRowMs).t === null && endOf([{ path: fTail, t: 0 }], lastRowMs).noRow === 1, 'a side whose only file has no readable last row has NO end, and says how many');

    /* THE ROW'S OWN CASE: the two streams overlap for 20.8 h, and the 12 h length threw away 8.8 h. */
    const lH = [{ path: write('lh.txt', span('2026-07-21T22:00:00.000', '2026-07-22T20:00:00.000')), t: nameH }];
    const lV = [{ path: write('lv.txt', span('2026-07-21T22:10:00.000', '2026-07-22T19:00:00.000')), t: nameV }];
    const wRows = windowFor(lH, lV, firstRowMs, lastRowMs);
    eq(wRows.t0 === Date.UTC(2026, 6, 21, 22, 10, 0), 't0 is still the LATER of the two first rows');
    eq(wRows.t1 === Date.UTC(2026, 6, 22, 19, 0, 0), 't1 is the EARLIER of the two LAST rows');
    eq(wRows.endOn === 'rows' && wRows.t1 - wRows.t0 > 12 * 3600000, `the window now runs past 12 h on this night (${((wRows.t1 - wRows.t0) / 3600000).toFixed(2)} h)`);
    eq(windowFor(lH, lV, firstRowMs).t1 === wRows.t0 + 12 * 3600000, 'and the 3-argument call still runs the old constant length — the defect, kept reachable');
    eq(windowFor(lH, lV, firstRowMs).endOn === 'length', '…and NAMES that it ran on a length rather than on a read end');

    // the cap binds, and says so
    const cH = [{ path: write('ch.txt', span('2026-07-21T20:00:00.000', '2026-07-23T06:00:00.000')), t: nameH }];
    const cV = [{ path: write('cv.txt', span('2026-07-21T20:00:00.000', '2026-07-23T08:00:00.000')), t: nameV }];
    const wCap = windowFor(cH, cV, firstRowMs, lastRowMs);
    eq(wCap.endOn === 'cap' && wCap.t1 === wCap.t0 + 24 * 3600000, 'a 34 h overlap is capped at the night bucket width, and the cap is NAMED');

    // an unreadable end falls back to the length and counts the files, never inventing an end
    const wNoEnd = windowFor([{ path: fTail, t: nameH }], lV, firstRowMs, lastRowMs);
    eq(wNoEnd.endOn === 'length-no-readable-end' && wNoEnd.noEnd === 1, 'a side with no readable end keeps the length and reports the file count (§∅)');

    /* Shrike 449 A1 — second 70 rolled onto 22:01:10 and reached a bin. The clock refuses it now. */
    const gT0 = Date.UTC(2026, 6, 21, 22, 0, 0);
    let gBody = HEAD;
    for (let s = 0; s < 12; s++) gBody += `2026-07-21T22:00:${String(s).padStart(2, '0')}.000;1000;${10 + s};20;30\n`;
    gBody += '2026-07-21T22:00:70.000;1000;99;20;30\n';
    const g = gridMotion([{ path: write('g.txt', gBody) }], gT0, gT0 + 120000, 1);
    eq(g.refusedRows === 1 && Number.isNaN(g[70]) && g[11] > 0, 'a row stamp the clock refuses is counted and never binned');

    /* Shrike 747 F2: a dropped file is counted by its reason, never silent. */
    const gd = gridMotion(
      [
        { path: write('g2.txt', gBody) },
        { path: join(dir, 'absent.txt') },
        { path: write('short.txt', HEAD + '2026-07-21T22:00:01.000;1000;1;2;3\n') },
        { path: write('noxyz.txt', 'Phone timestamp;a;b;c\n' + gBody.split('\n').slice(1).join('\n')) }
      ],
      gT0,
      gT0 + 120000,
      1
    );
    eq(JSON.stringify(gd.droppedFiles) === JSON.stringify({ unreadable: 1, short: 1, noXyz: 1 }), `each dropped file is counted by its reason, got ${JSON.stringify(gd.droppedFiles)}`);
    eq(/^3 file\(s\) not gridded \(1 unreadable, 1 under ten lines, 1 with no x\/y\/z column\)/.test(droppedLine(gd.droppedFiles)), 'the night row names the dropped files');
    eq(droppedLine(g.droppedFiles) === null, 'a night that dropped nothing prints no drop line');

    /* Shrike 747 S1: "nothing new" is a success only over a walk that found captures. */
    eq(nothingNewExit({ captures: 0, nights: 0, done: 1 }).code === 1, 'an empty walk beside a ledger row exits 1, not 0');
    eq(/not re-found/.test(nothingNewExit({ captures: 0, nights: 0, done: 1 }).reason), 'and it says the ledger nights were not re-found');
    eq(nothingNewExit({ captures: 4, nights: 0, done: 1 }).code === 1, 'captures that index into no night are still a run that measured nothing');
    eq(nothingNewExit({ captures: 4, nights: 2, done: 2 }).code === 0, 'a walk that re-found its nights is a quiet day, exit 0');
    eq(nothingNewExit({ captures: 0, nights: 0, done: 0 }).reason === null, 'no ledger row keeps the existing no-paired-night path');

    /* Shrike 747 F1: the population is the ACC captures, not every walked file. */
    const walked = [{ name: 'readme.txt' }, { name: 'Polar_H10_TEST_20260721220000_ACC.txt' }];
    eq(captureEntries(walked).length === 1 && captureEntries(walked)[0].name.endsWith('_ACC.txt'), 'the population counts 1 ACC capture of 2 walked files');

    // streams that never overlap are REFUSED, not given a window
    const nH = [{ path: write('nh.txt', span('2026-07-21T22:00:00.000', '2026-07-21T23:00:00.000')), t: nameH }];
    const nV = [{ path: write('nv.txt', span('2026-07-22T05:00:00.000', '2026-07-22T06:00:00.000')), t: nameV }];
    const wNo = windowFor(nH, nV, firstRowMs, lastRowMs);
    eq(wNo.t0 !== null && wNo.t1 === null && /do not overlap/.test(wNo.reason), 'two streams that never overlap get NO window and a named reason');
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
  console.log(`all ${n} selftests passed`);
  process.exit(0);
}

/* THE SWALLOW THAT WAS HERE: the `catch` returned the accumulator, so a subdirectory present and
   unreadable contributed nothing and left no trace — an unreadable tree and an empty one read the
   same, which is ∅. Both are still walked past rather than refused, because one unreadable
   subdirectory is reduced coverage over a corpus of many; what changes is that the walk now NAMES
   which directories it could not read, and the population line below carries the count. */
const walk = (d, out = [], unreadable = []) => {
  let ents = [];
  try {
    ents = readdirSync(d, { withFileTypes: true });
  } catch (e) {
    unreadable.push(`${d}: ${e.code || e.message}`);
    return out;
  }
  for (const e of ents) {
    const p = join(d, e.name);
    if (e.isDirectory()) walk(p, out, unreadable);
    else out.push({ name: e.name, path: p });
  }
  return out;
};
/* The walk publishes what it walked. The lister reads the ROOT with no `catch`, so an unreadable
   `--src` reaches `snapshotEntries` as a named errno and refuses — the existence guard above answers
   ENOENT only. Members are paths relative to the root, because two subdirectories may hold one
   filename and a bare name would collapse them into one member. */
const unreadableDirs = [];
let srcEntries = [];
const listCaptureFiles = (root) => {
  readdirSync(String(root));
  unreadableDirs.length = 0;
  srcEntries = walk(String(root), [], unreadableDirs);
  /* THE POPULATION IS THE ACC CAPTURES, not every walked file (Shrike 747 F1). A `--src` that holds one
     `readme.txt` read as a clean population of one file. `stampMs` answers `null` for a name that is not
     an ACC capture, so a refused stamp (`false`) stays in: it is a capture this run could not read. */
  return captureEntries(srcEntries).map((e) => e.path.slice(String(root).length).replace(/^[/\\]/, ''));
};
const POP = { list: listCaptureFiles, unit: 'files' };
const popBefore = snapshotEntries(SRC, POP);
if (!popBefore.ok) {
  console.error(`wearable-sync: ${popBefore.reason} — ${SRC}`);
  process.exit(2);
}
const index = {};
const refusedStamps = [];
const bucketOn = { row: 0, name: 0 };
let movedBucket = 0;
for (const { name, path } of srcEntries) {
  const t = stampMs(name);
  if (t === null) continue;
  if (t === false) {
    refusedStamps.push(name);
    continue;
  }
  const dev = IS_H10.test(name) ? 'H10' : IS_VER.test(name) ? 'VER' : null;
  if (!dev) continue;
  const b = bucketOf(t, path, firstRowCached);
  bucketOn[b.on] += 1;
  if (b.on === 'row' && b.key !== nightOf(t)) movedBucket += 1;
  (index[b.key] ||= { H10: [], VER: [] })[dev].push({ path, t });
}

if (refusedStamps.length) {
  const shown = [...refusedStamps].sort().slice(0, 6);
  console.log(
    `refused ${refusedStamps.length} ACC file(s) whose filename stamp field is not a readable time (DexClock.fileStamp): ${shown.join(', ')}` +
      (refusedStamps.length > 6 ? ` … +${refusedStamps.length - 6} more` : '') +
      '\n'
  );
}

const bucketed = bucketOn.row + bucketOn.name;
if (bucketed) {
  console.log(
    `bucketed ${bucketed} ACC file(s) by night: ${bucketOn.row} on the first data row, ${bucketOn.name} on the filename stamp (the head carries no parseable row)` +
      (movedBucket ? `\n${movedBucket} file(s) sit in a different night than their filename stamp names` : '') +
      '\n'
  );
}

/* Bin tri-axial ACC onto a uniform grid as MEAN ABSOLUTE SAMPLE-TO-SAMPLE CHANGE.
   The differencing removes gravity and posture before any resampling, so a device
   lying at a different tilt cannot contribute a constant that survives binning. A
   slot no sample reached stays NaN — never 0, which the correlator would read as
   "measured stillness" rather than "not measured".
   Each row stamp goes through `CK.parseTimestamp`, as the head and tail probes do (Shrike 449 A1): a
   bare `Date.UTC` on regex slices rolled second 70 or month 13 onto a real instant. A refused row is
   counted on `refusedRows`, never binned. */
function droppedLine(d) {
  /* `gridMotion` always writes all three counts. A count that is absent gives no line, never a 0. */
  if (!d) return null;
  const n = d.unreadable + d.short + d.noXyz;
  return n ? `${n} file(s) not gridded (${d.unreadable} unreadable, ${d.short} under ten lines, ${d.noXyz} with no x/y/z column) — the night measures without them` : null;
}
function gridMotion(files, t0, t1, fs) {
  const n = Math.floor(((t1 - t0) / 1000) * fs);
  if (n <= 0) return null;
  const sum = new Float64Array(n),
    cnt = new Float64Array(n);
  let refused = 0;
  /* Every file this reader drops is counted by its reason (Shrike 747 F2). The night still measures
     over the files that remain, and the row names the absent ones. */
  const dropped = { unreadable: 0, short: 0, noXyz: 0 };
  for (const { path } of files) {
    let txt;
    try {
      txt = readFileSync(path, 'utf8');
    } catch {
      dropped.unreadable++;
      continue;
    }
    const lines = txt.split('\n');
    if (lines.length < 10) {
      dropped.short++;
      continue;
    }
    const head = lines[0].split(';').map((s) => s.trim().toLowerCase());
    const ix = ['x', 'y', 'z'].map((c) => head.findIndex((h) => h.startsWith(c)));
    if (ix.some((v) => v < 0)) {
      dropped.noXyz++;
      continue;
    }
    let px = null,
      py = 0,
      pz = 0;
    for (let i = 1; i < lines.length; i++) {
      const c = lines[i].split(';');
      if (c.length < 4) continue;
      const stamp = String(c[0]).trim();
      if (!ISO.test(stamp)) continue;
      const t = CK.parseTimestamp(stamp);
      if (!t || !isFinite(t.tMs)) {
        refused++;
        continue;
      }
      const ms = t.tMs;
      const x = +c[ix[0]],
        y = +c[ix[1]],
        z = +c[ix[2]];
      if (!isFinite(x) || !isFinite(y) || !isFinite(z)) continue;
      if (px != null && ms >= t0 && ms < t1) {
        const b = Math.floor(((ms - t0) / 1000) * fs);
        if (b >= 0 && b < n) {
          sum[b] += Math.abs(x - px) + Math.abs(y - py) + Math.abs(z - pz);
          cnt[b]++;
        }
      }
      px = x;
      py = y;
      pz = z;
    }
  }
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = cnt[i] ? Math.log1p(sum[i] / cnt[i]) : NaN;
  out.refusedRows = refused;
  out.droppedFiles = dropped;
  return out;
}

/* Already-measured nights, so a daily run is incremental. Only nights that were
   actually MEASURED are skipped: a night that failed for want of shared movement
   is retried, because the raw data may since have grown (a late session sync), and
   silently inheriting an old failure is how a blind spot becomes permanent. */
let prior = [];
if (SKIP_EXISTING && JSON_OUT && existsSync(JSON_OUT)) {
  try {
    prior = JSON.parse(readFileSync(JSON_OUT, 'utf8'));
  } catch {
    console.error(`wearable-sync: ${JSON_OUT} is unreadable — measuring everything rather than trusting it`);
    prior = [];
  }
}
const done = new Set(prior.filter((r) => r && r.confident).map((r) => r.night));
const keys = Object.keys(index)
  .filter((k) => (!ONLY || k === ONLY) && index[k].H10.length && index[k].VER.length && !done.has(k))
  .sort();
const population = populationVerdict(popBefore, snapshotEntries(SRC, POP), {
  tool: 'tools/wearable-sync.mjs',
  evidence: ['tools/wearable-sync.mjs']
});
console.log(
  `population: ${population.population.checked} ACC capture file(s) of ${srcEntries.length} file(s) walked under ${SRC}` +
    (unreadableDirs.length ? `, ${unreadableDirs.length} subdirectory/ies unreadable (${unreadableDirs.slice(0, 3).join('; ')})` : '') +
    `; ${Object.keys(index).length} night(s) carry an ACC stamp and ${keys.length} are measured here.`
);
console.log(
  `the remainder is named, not dropped: ${refusedStamps.length} refused stamp(s)` +
    (ONLY ? `, --night ${ONLY} selects one night` : '') +
    (done.size ? `, ${done.size} already measured` : '') +
    ', and a night without BOTH devices cannot be paired.'
);
console.log(`POPULATION ${JSON.stringify(population)}`);
if (done.size) console.log(`skipping ${done.size} night(s) already measured in ${JSON_OUT}\n`);
if (!keys.length) {
  /* "Nothing left to do" is SUCCESS, not failure. On a daily timer the second run
     of the day has nothing new, and exiting non-zero there would cry wolf every
     day until the alert is ignored — which is how a real failure gets missed. */
  const quiet = nothingNewExit({ captures: population.population.checked, nights: Object.keys(index).length, done: done.size });
  if (quiet.code === 0) {
    console.log(`nothing new — all ${done.size} night(s) already measured in ${JSON_OUT}`);
    process.exit(0);
  }
  if (quiet.reason) {
    console.error(`wearable-sync: ${quiet.reason}`);
    process.exit(quiet.code);
  }
  console.error(`wearable-sync: no night under ${SRC} has BOTH an H10 and a Verity ACC file`);
  process.exit(1);
}
console.log(`wearable-sync — H10 vs Verity, ${keys.length} night(s), ${WIN}s windows / ${HOP}s hop / +/-${MAXLAG}s search @ ${FS_HZ} Hz\n`);
/* `drift(ppm)` prints a dash unless the slope is IDENTIFIABLE (§F7), and `spread` rides beside MAD
   because MAD alone reports 0.00 on a quantised plateau while two windows sit 1.2 s away. Same rule as
   the trio printer: a number does not appear without the thing that bounds it. */
console.log('night        H10 VER   span   offset(s)  drift(ppm)  usable  medR   MAD spread  verdict');
const rows = [];
for (const k of keys) {
  const g = index[k];
  /* The window anchors on each stream's FIRST DATA ROW and ENDS at the earlier of the two streams'
     LAST rows, capped — see `firstRowMs`, `lastRowMs` and `windowFor`. A night that offers no readable
     start, or whose streams do not overlap at all, is REPORTED, not skipped silently. */
  const w = windowFor(g.H10, g.VER, firstRowCached, lastRowMs);
  if (w.t0 === null) {
    console.log(`${k}  — no readable start on one of the streams (no first row and no filename stamp)`);
    continue;
  }
  if (w.t1 === null) {
    console.log(`${k}  — ${w.reason}`);
    continue;
  }
  const { t0, t1 } = w;
  if (w.onName) console.log(`${k}  — ${w.onName} file(s) carry no parseable first row and keep their filename stamp`);
  if (w.endOn !== 'rows') console.log(`${k}  — window END is ${w.endOn}, not the streams' own last rows (${w.noEnd} file(s) carry no parseable last row)`);
  const A = gridMotion(g.H10, t0, t1, FS_HZ),
    B = gridMotion(g.VER, t0, t1, FS_HZ);
  if (!A || !B) {
    console.log(`${k}  — could not grid one of the streams`);
    continue;
  }
  for (const [side, G] of [
    ['H10', A],
    ['Verity', B]
  ]) {
    const line = droppedLine(G.droppedFiles);
    if (line) console.log(`${k}  — ${side}: ${line}`);
  }
  if (A.refusedRows || B.refusedRows) console.log(`${k}  — ${A.refusedRows} H10 and ${B.refusedRows} Verity row(s) carry a stamp the clock refuses; they are not binned`);
  const r = DSP.alignEnvelopes(A, B, FS_HZ, { windowSec: WIN, hopSec: HOP, maxLagSec: MAXLAG, nullIters: 20 });
  const span = (Math.min(A.length, B.length) / FS_HZ / 3600).toFixed(2);
  const row = {
    night: k,
    nH10: g.H10.length,
    nVer: g.VER.length,
    spanH: +span,
    anchor: { t0, onRow: w.onRow, onName: w.onName },
    window: { t0, t1, endOn: w.endOn, hours: +((t1 - t0) / 3600000).toFixed(2) },
    refusedRows: { H10: A.refusedRows, VER: B.refusedRows },
    droppedFiles: { H10: A.droppedFiles, VER: B.droppedFiles },
    ...r
  };
  delete row.windows; // the per-window detail is for --json, not the console
  rows.push({ ...row, windows: r.windows });
  console.log(
    `${k} ${String(g.H10.length).padStart(4)}${String(g.VER.length).padStart(4)} ${span.padStart(6)} h` +
      (r.offsetSec == null
        ? '        —          —        —     —      —   '
        : `${r.offsetSec.toFixed(2).padStart(10)}${(r.driftPpm == null ? '—' : r.driftPpm.toFixed(1)).padStart(12)}${(r.nUsable + '/' + r.nWindows).padStart(8)}${(r.medR == null ? '—' : r.medR.toFixed(2)).padStart(7)}${(r.madSec == null ? '—' : r.madSec.toFixed(2)).padStart(6)}${(r.lagSpreadSec == null ? '—' : r.lagSpreadSec.toFixed(2)).padStart(7)}  `) +
      (r.confident ? 'MEASURED' : `— ${(r.reason || '').slice(0, 52)}`)
  );
}
const ok = rows.filter((r) => r.confident);
console.log(`\n${ok.length} of ${rows.length} night(s) measured.`);
if (ok.length) {
  const L = ok.map((r) => r.offsetSec).sort((a, b) => a - b);
  const med = L[L.length >> 1];
  console.log(`offset: median ${med.toFixed(2)} s   range ${L[0].toFixed(2)} … ${L[L.length - 1].toFixed(2)} s`);
  console.log(`|offset| > 1 s on ${ok.filter((r) => Math.abs(r.offsetSec) > 1).length} of ${ok.length} measured night(s)`);
  const D2 = ok
    .filter((r) => r.driftPpm != null)
    .map((r) => r.driftPpm)
    .sort((a, b) => a - b);
  /* The drift summary reports how many nights it could NOT resolve, first. A median over the survivors
     alone is a selected statistic — the earlier version quoted one across nights where 7 of 14 were an
     atom at exactly 0.0 ppm, which reads as agreement and is a quantisation artefact (§F7). */
  const nRefused = ok.length - D2.length;
  if (D2.length)
    console.log(`drift : median ${D2[D2.length >> 1].toFixed(1)} ppm   range ${D2[0].toFixed(1)} … ${D2[D2.length - 1].toFixed(1)} ppm   (over the ${D2.length} night(s) where it is identifiable)`);
  if (nRefused)
    console.log(
      `drift : NOT IDENTIFIABLE on ${nRefused} of ${ok.length} measured night(s) — the slope's 95% interval spans zero, or its median is a quantised-lag tie block. Those nights have an offset and no drift, which is the honest pair.`
    );
  /* A wearable offset above a second is not a rounding detail: it is larger than every physiological
     latency this suite measures between these two devices, so it corrupts any cross-device timing
     before the physiology is even reached. Say so rather than printing a number and moving on. */
  const bad = ok.filter((r) => Math.abs(r.offsetSec) > 1);
  if (bad.length)
    console.log(
      `\n⚠ ${bad.length} night(s) exceed 1 s — larger than the cross-device physiological latencies measured on this corpus, so any cross-device timing on those nights carries it as a bias.`
    );
}
if (JSON_OUT) {
  // Merge, never overwrite: a daily run must not drop the nights it skipped.
  const merged = prior.filter((r) => r && !rows.some((n) => n.night === r.night)).concat(rows);
  merged.sort((a, b) => (a.night < b.night ? -1 : 1));
  writeFileSync(JSON_OUT, JSON.stringify(merged, null, 2) + '\n');
  console.log(`\nper-window detail → ${JSON_OUT}`);
}
