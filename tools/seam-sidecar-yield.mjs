#!/usr/bin/env node
// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
//
// WHAT THE BOX'S SEAM SIDECAR FOUND, AND ON WHAT POPULATION IT LOOKED.
//
// `_SeamSidecar` (capture-host/writers.py) writes `<base>SEAMS.txt` beside every stream it scans, and
// its own docstring says why nothing consumes it yet: "EMITTED, NOT ENFORCED (owner decision
// 2026-09-16) … consumption is a separate unit precisely so the emission can be proven on real
// nights before any `computeHash` moves." This tool is that proof, or its refusal. It reads the
// sidecars the corpus already holds and answers one pre-stated question before any node is wired.
//
// THE POPULATION IS THE WHOLE QUESTION. The sidecar judges the interval between the previous sample
// and this one, so a writer session that starts fresh stores its first sample and judges nothing.
// That is right on a first connect and wrong on a reconnect, where the previous sample is the last
// row of the file this instance appends to. Measured 2026-09-21 on the owner's H10 night: the device
// clock stepped at the FIRST row of session 2, the file carried 178 `# final … seams=0` lines and 0
// seam rows, and 177 of 177 boundaries went unexamined. `examined` was true and reported on the
// wrong population.
//
// The arithmetic decides it per file, with no guess. A stream of `samples` rows scanned by `S` writer
// sessions holds `samples - 1` adjacent intervals in all. A sidecar that examines every boundary
// reports `sum(examined) == samples - 1`; one that skips every boundary reports `samples - S`. The
// difference IS the number of boundaries that reached an examined population, and the criterion is
// that none is left out.
//
// THE SIDECARS ARE NOT THE POPULATION. A census that walks `*SEAMS.txt` cannot see a capture stream
// that carries no sidecar, so a stream the writer never fed was absent from every count and the
// headline read as a complete census (report 458.1). The walk therefore returns the streams as well,
// and a stream of a seam-fed kind with no sidecar beside it holds a PASS to UNKNOWN by name.
//
// §∅: a file whose companion stream is absent or unreadable is EXCLUDED by name. It is never counted
// as a file with zero unexamined boundaries, because a sidecar we could not place against its stream
// has told us nothing about its population.

import { spawnSync } from 'node:child_process';
import { existsSync, openSync, readSync, closeSync, statSync, readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeVerdict, printVerdict } from './verdict-emit.mjs';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { collapseHome } from './home-paths.mjs';

const BOUND_DEFAULT_MS = 60000;

/* ── WHICH STREAMS ARE OWED A SIDECAR, from the writer's own declaration ─────────────────────────
   `SEAM_FED_WRITERS` (capture-host/writers.py) names the ten entry points that carry a device clock,
   and `capture-host/tests/test_seam_sidecar.py` holds that tuple to the feed. The population below
   is read from it, never from the sidecars a corpus happens to hold: a set derived from the sample
   cannot name a kind whose sidecar is absent EVERYWHERE, which is the strongest form of the question
   (measured 2026-12-08 over the local corpus: GYRO, MAG, PLETHA and PPG2W are declared fed and carry
   not one sidecar).

   ⚠️ THE TAG IS NOT THE WRITER'S NAME UPPER-CASED. `capture_filename` writes `<…>_<STREAM>.<ext>`
   from the writer's own stream token (`:744`), which makes nine of the ten tags the token in capital
   letters — and `write_muse` is the tenth: capture.py opens it as
   `StreamWriter(_path('raw', 'txt'), 'muse', …)`, so the headband's file reads `…_RAW.txt`. A map
   built by upper-casing the names would hunt for a `_MUSE.txt` no night holds, and every headband
   stream would read as a kind outside this question. */
const SEAM_FED_TAG_BY_WRITER = {
  write_ecg: 'ECG',
  write_acc: 'ACC',
  write_pletha: 'PLETHA',
  write_ppg: 'PPG',
  write_ppg2w: 'PPG2W',
  write_gyro: 'GYRO',
  write_mag: 'MAG',
  write_ppi: 'PPI',
  write_hr: 'HR',
  write_muse: 'RAW'
};
const WRITERS_PY = fileURLToPath(new URL('../capture-host/writers.py', import.meta.url));

/**
 * The stream tags a sidecar is owed, held to `SEAM_FED_WRITERS` in `writersPy`.
 *
 * A writer added to that tuple with no tag here is NAMED and holds the verdict: the tool would
 * otherwise read a whole stream kind as outside the question, silently, which is the one outcome a
 * declared set exists to prevent.
 */
export function seamFedTags(writersPy = WRITERS_PY) {
  const all = Object.values(SEAM_FED_TAG_BY_WRITER).sort();
  let src;
  try {
    src = readFileSync(writersPy, 'utf8');
  } catch {
    return { tags: all, source: 'declared-map', writers: [], undeclaredWriters: [], reason: "capture-host/writers.py is not beside this tool, so the tag set is this tool's own declaration" };
  }
  /* ANCHORED AT A LINE START: a prose mention of the tuple inside a comment would otherwise answer
     for the tuple itself, and the first match wins. */
  const m = src.match(/^SEAM_FED_WRITERS = \(([^)]*)\)/m);
  const writers = m ? [...m[1].matchAll(/"(write_[a-z0-9_]+)"/g)].map((x) => x[1]) : [];
  if (!writers.length) return { tags: all, source: 'declared-map', writers: [], undeclaredWriters: [], reason: "writers.py names no seam-fed writer, so the tag set is this tool's own declaration" };
  const undeclaredWriters = writers.filter((w) => !(w in SEAM_FED_TAG_BY_WRITER)).sort();
  const tags = [...new Set(writers.filter((w) => w in SEAM_FED_TAG_BY_WRITER).map((w) => SEAM_FED_TAG_BY_WRITER[w]))].sort();
  return {
    tags,
    source: 'writers.py',
    writers,
    undeclaredWriters,
    reason: undeclaredWriters.length ? `${undeclaredWriters.length} seam-fed writer(s) carry no stream tag in this tool: ${undeclaredWriters.join(', ')}` : null
  };
}

// `fix(capture-host): a resumed seam sidecar examines the reconnect boundary` (#2902, 8f19897eb,
// 2026-09-22). Before it, a resumed sidecar stored its first sample and judged nothing, so EVERY
// reconnect boundary of an earlier night sits outside every examined population. Captured bytes are
// immutable, so no re-run repairs one — the criterion therefore binds on the nights recorded SINCE,
// and the earlier nights are reported beside it as the history they are.
const SEED_FIX_DAY = '2026-09-22';

/** The capture day, from the 14-digit stamp the filename carries, else the file's own mtime. */
function captureDay(path) {
  const m = basename(path).match(/(20\d{2})(\d{2})(\d{2})\d{6}/);
  if (m) return { day: `${m[1]}-${m[2]}-${m[3]}`, source: 'filename-stamp' };
  try {
    /* LOCAL getters on purpose: the filename stamp above is floating local wall clock, so the mtime
       fallback converts its instant to the same floating local day (Clock Contract §4, anchor 3).
       `getUTC*` here would date an 01:00 capture east of UTC to the day before its own stamp. */
    const d = new Date(statSync(path).mtimeMs);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return { day: iso, source: 'mtime' };
  } catch {
    return { day: null, source: null };
  }
}

/**
 * Every `*.txt` under `root`, found by `find` so a deep corpus tree costs one process, split into
 * the sidecars and the capture streams a sidecar could annotate.
 *
 * ⚠️ `-L` IS LOAD-BEARING: `find` under its default `-P` does not follow a symlinked START POINT, so
 * it treats such a root as a plain file, matches nothing and EXITS 0. Two of this rig's corpus roots
 * are symlinks, and the census then read `0 found under 1 named root(s)` over a tree holding 17984
 * `*.txt` files. That reason blamed the corpus for a blindness of the instrument
 * (`docs/CORPUS-LOCATIONS.md` measured the same trap on 2026-08-27). `-L` also descends a symlinked
 * night directory, and a symlink loop exits non-zero, which the partial arm below already names.
 *
 * §4b: `find` exits non-zero when any part of the tree went unread, and it still prints everything
 * it did reach. Discarding that output turns a census of an UNKNOWN population into a census of no
 * population, reported as a clean one — so the rows are kept and the partial walk is named instead.
 *
 * THE STREAMS ARE WALKED BECAUSE A SIDECAR CENSUS CANNOT SEE A STREAM THAT HAS NONE (report 458.1).
 * `<base>SEAMS.txt` and `<base>RUNS.txt` are the two sidecar names `writers.py` derives by rule
 * (`:1287`, `:1552`), so what is left and carries a `_<KIND>.txt` tail is a capture stream.
 */
function findTxt(root) {
  const r = spawnSync('find', ['-L', root, '-name', '*.txt', '-type', 'f'], {
    encoding: 'utf8',
    maxBuffer: 1 << 26
  });
  const all = String(r.stdout || '')
    .split('\n')
    .filter(Boolean)
    .sort();
  const files = [];
  const streams = [];
  for (const f of all) {
    const b = basename(f);
    if (b.endsWith('SEAMS.txt')) files.push(f);
    else if (!b.endsWith('RUNS.txt') && /_[A-Z0-9]+\.txt$/.test(b)) streams.push(f);
  }
  const partial = r.status !== 0;
  return {
    files,
    streams,
    partial,
    reason: partial ? `the walk exited ${r.status === null ? 'on a signal' : r.status}, so part of this tree went unread` : null
  };
}

/** Newline count of `path`, streamed in fixed chunks so a 3-million-row stream costs no memory. */
function countLines(path) {
  const CHUNK = 1 << 20;
  const buf = Buffer.allocUnsafe(CHUNK);
  let fd;
  try {
    fd = openSync(path, 'r');
  } catch {
    return null;
  }
  let lines = 0;
  let lastByte = 0;
  try {
    for (;;) {
      const n = readSync(fd, buf, 0, CHUNK, null);
      if (n <= 0) break;
      for (let i = 0; i < n; i++) if (buf[i] === 10) lines++;
      lastByte = buf[n - 1];
    }
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
  // A final row with no trailing newline is still a row.
  if (lastByte !== 10 && lines > 0) lines++;
  else if (lines === 0 && statSync(path).size > 0) lines = 1;
  return lines;
}

/** The leading comment and header lines of a capture stream, which are not samples. */
function headerLines(path) {
  let fd;
  try {
    fd = openSync(path, 'r');
  } catch {
    return null;
  }
  const buf = Buffer.allocUnsafe(1 << 14);
  let n = 0;
  try {
    n = readSync(fd, buf, 0, buf.length, 0);
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
  const head = buf.slice(0, n).toString('utf8').split('\n');
  let k = 0;
  for (const line of head) {
    if (line.startsWith('#')) {
      k++;
      continue;
    }
    // One column header, recognised by carrying no digit-led first field.
    if (k === head.length) break;
    if (/^[A-Za-z_]/.test(line)) k++;
    break;
  }
  return k;
}

/** Parse one sidecar: its header, its `# final` sessions and its seam rows. */
function readSidecar(path) {
  const r = spawnSync('cat', [path], { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.status !== 0) return null;
  const out = {
    stream: null,
    boundMs: null,
    sessions: [],
    seamRows: 0,
    stepsRead: 0,
    stepFieldUnreadable: 0,
    maxStepMs: null,
    maxStepAt: null,
    malformed: 0
  };
  for (const line of r.stdout.split('\n')) {
    if (!line) continue;
    if (line.startsWith('# stream=')) {
      out.stream = (line.match(/stream=([^\s]+)/) || [])[1] ?? null;
      const b = line.match(/bound_ms=(\d+)/);
      out.boundMs = b ? Number(b[1]) : null;
      continue;
    }
    if (line.startsWith('# final')) {
      const se = line.match(/seams=(\d+)/);
      const ex = line.match(/examined=(\d+)/);
      if (!se || !ex) {
        out.malformed++;
        continue;
      }
      out.sessions.push({ seams: Number(se[1]), examined: Number(ex[1]) });
      continue;
    }
    if (line.startsWith('#') || line.startsWith('phone_ts')) continue;
    const f = line.split(';');
    if (f.length < 7) {
      out.malformed++;
      continue;
    }
    out.seamRows++;
    /* §∅ (report 458.2): `Number('')` is 0, so an EMPTY step field left `maxStepMs` at its 0 initial
       value while `seamRows` rose, and the report below then read "the largest device step reads
       0.000 ms" — a MEASURED zero, which is the opposite claim to an absent one. The maximum starts
       at `null`, and a step raises it only when its own field parsed. An unparseable field is
       counted by name rather than dropped. */
    const raw = String(f[2] ?? '').trim();
    const step = raw === '' ? Number.NaN : Math.abs(Number(raw));
    if (!Number.isFinite(step)) {
      out.stepFieldUnreadable++;
      continue;
    }
    out.stepsRead++;
    if (out.maxStepMs === null || step > out.maxStepMs) {
      out.maxStepMs = step;
      out.maxStepAt = f[0] || null;
    }
  }
  return out;
}

/** The capture stream a sidecar annotates: `<base>SEAMS.txt` sits beside `<base>.txt`. */
function companionOf(path) {
  const b = basename(path);
  if (!b.endsWith('SEAMS.txt')) return null;
  return join(dirname(path), `${b.slice(0, -'SEAMS.txt'.length)}.txt`);
}

/** The stream kind, taken from the sidecar's own name, so an unparsed header costs nothing. */
function kindOf(path) {
  const m = basename(path).match(/_([A-Z0-9]+)SEAMS\.txt$/);
  return m ? m[1] : 'unknown';
}

/* THE FILENAME LAYOUT NAMES THE PROVENANCE (residue
   `2026-12-08-the-seam-sidecar-covers-two-percent-of-the-capture-streams`). `capture_filename` in
   `capture-host/writers.py` writes the 14-digit stamp CONTIGUOUS, and Polar Sensor Logger writes the
   same stamp UNDERSCORE-SEPARATED (`…_YYYYMMDD_HHMMSS_KIND`). That file's own comment is the
   authority, and it carries the incident where a reader read the two layouts as one.

   A FOREIGN EXPORT NEVER HAD A SIDECAR TO LOSE, so it sits outside this question rather than inside
   the gap. A host-written stream with no sidecar sits inside it. A name matching neither layout keeps
   its own bucket and keeps holding the verdict, because an unread layout is not a foreign one. */
export function streamLayout(path) {
  const b = basename(path);
  if (/\d{8}_\d{6}_[A-Z0-9]+\.txt$/.test(b)) return 'foreign';
  if (/\d{14}_[A-Z0-9]+\.txt$/.test(b)) return 'host';
  return 'unknown';
}

/** One per stream kind. `null` maxima, because a maximum over no seam row is not 0 (§∅). */
function newKind() {
  return {
    files: 0,
    filesSinceFix: 0,
    sessions: 0,
    seams: 0,
    examined: 0,
    intervals: 0,
    boundaries: 0,
    boundariesExamined: 0,
    boundariesSinceFix: 0,
    boundariesExaminedSinceFix: 0,
    maxStepMs: null,
    unplaceable: 0
  };
}

/**
 * The census over every `*SEAMS.txt` under `dirs`. Returns the report lines and the verdict rather
 * than printing either, so the selftest below drives every branch over a planted tree.
 */
function census(dirs, writersPy = WRITERS_PY) {
  const files = [];
  const streams = [];
  // A named root that does not exist, or one `find` could not walk in full, is NAMED. Skipping it
  // silently would let a typo read as a clean corpus with nothing to answer for.
  const rootStates = [];
  /* ONE TREE COUNTED ONCE, WHATEVER PATH NAMED IT. `-L` reaches a symlinked root, and that is also
     how one tree arrives twice: `/srv/data/tepna-corpus` is a symlink to the NAS copy, so a caller
     naming both paths, or a parent and a child, doubles every figure below. `realpathSync` on each
     root rewrites every found path to its canonical form, and the set drops the second arrival. A
     lexical compare cannot do this — `path.resolve` never reads a symlink (memory
     `a-lexical-root-compare-cannot-see-a-symlinked-root`, PR 5569). */
  const seen = new Set();
  let pathsDeduped = 0;
  const keep = (into, canon) => {
    if (seen.has(canon)) {
      pathsDeduped += 1;
      return;
    }
    seen.add(canon);
    into.push(canon);
  };
  for (const d of dirs) {
    if (!existsSync(d)) {
      rootStates.push({ root: collapseHome(d), state: 'absent', reason: 'the named root does not exist' });
      continue;
    }
    let real = d;
    let realReason = null;
    try {
      real = realpathSync(d);
    } catch (e) {
      realReason = `the canonical path of this root went unread (${e.code || 'unknown'}), so a second naming of one tree cannot be dropped`;
    }
    const w = findTxt(d);
    const canon = (f) => (f === d ? real : f.startsWith(d + sep) ? real + f.slice(d.length) : f);
    for (const f of w.files) keep(files, canon(f));
    for (const f of w.streams) keep(streams, canon(f));
    const empty = !w.partial && w.files.length + w.streams.length === 0;
    rootStates.push({
      root: collapseHome(d),
      state: w.partial ? 'partial' : empty ? 'empty' : 'read',
      reason: w.reason || (empty ? 'the walk read this tree in full and found no `*.txt` file, so this root names no population' : realReason)
    });
  }
  /* AN UNREAD ROOT IS A NAMED SET, never `state !== 'read'`. An EMPTY root was walked in full, and
     with `-L` above the one cause that made an empty read a lie is gone — a permission error exits
     non-zero and reads `partial` instead. So an empty root is named and counted, and it holds no
     PASS (§7 decision 2026-12-08; the rejected option held the PASS and over-refused a corpus root
     that is simply new). */
  const rootsUnread = rootStates.filter((r) => r.state === 'absent' || r.state === 'partial').length;
  const rootsEmpty = rootStates.filter((r) => r.state === 'empty').length;

  const byKind = new Map();
  const excluded = [];
  let checked = 0;
  let sessions = 0;
  let seamRows = 0;
  let examined = 0;
  let intervals = 0;
  let boundaries = 0;
  let boundariesExamined = 0;
  let stepsRead = 0;
  let stepFieldUnreadable = 0;
  let maxStepMs = null;
  let maxStepKind = null;
  let maxStepAt = null;
  let filesWithSeam = 0;
  let malformed = 0;
  let unplaceable = 0;
  let datedByMtime = 0;
  let undated = 0;
  let boundariesSinceFixByMtime = 0;
  let boundariesUndated = 0;
  let filesSinceFix = 0;
  let boundariesSinceFix = 0;
  let boundariesExaminedSinceFix = 0;

  /* The sidecars that judged at least one session. Only these annotate their stream (Shrike report
     681 F1): a sidecar with no `# final` line decided nothing about any boundary. */
  const judged = new Set();
  for (const path of files) {
    const kind = kindOf(path);
    const sc = readSidecar(path);
    if (!sc || sc.sessions.length === 0) {
      excluded.push({ kind, reason: sc ? 'no `# final` session line' : 'unreadable sidecar' });
      continue;
    }
    judged.add(path);
    const comp = companionOf(path);
    const compLines = comp && existsSync(comp) ? countLines(comp) : null;
    if (compLines === null) {
      excluded.push({ kind, reason: 'the companion stream is absent or unreadable' });
      continue;
    }
    const hdr = headerLines(comp);
    if (hdr === null) {
      excluded.push({ kind, reason: 'the companion stream header could not be read' });
      continue;
    }
    const samples = compLines - hdr;
    /* THE DENOMINATOR `examined` IS A SHARE OF (report 458.3). A stream of `samples` rows holds
       `samples - 1` adjacent intervals, and the figure was computed here and never published, so a
       reader met `examined 1,284,660` with nothing to read it against. */
    const fileIntervals = Math.max(0, samples - 1);
    const S = sc.sessions.length;
    const ex = sc.sessions.reduce((a, s) => a + s.examined, 0);
    const sm = sc.sessions.reduce((a, s) => a + s.seams, 0);
    // samples - S intervals when every boundary is skipped; samples - 1 when none is.
    const bExamined = ex - (samples - S);
    const b = S - 1;

    // §∅: a count outside [samples - S, samples - 1] means the sidecar and the stream do not count
    // ONE population, so this file says nothing about its boundaries and is excluded by name rather
    // than clamped into the tally. Measured on HR: the sidecar feeds on every notification while the
    // writer drops rows, so `examined` can exceed the intervals the file holds.
    if (bExamined < 0 || bExamined > b) {
      unplaceable++;
      excluded.push({
        kind,
        reason: `the sidecar examined ${ex} interval(s) where the stream holds ${Math.max(0, samples - 1)}, so the two do not count one population`
      });
      const ko = byKind.get(kind) ?? newKind();
      ko.unplaceable++;
      byKind.set(kind, ko);
      continue;
    }

    /* THE DATING BASIS DECIDES THE CRITERION POPULATION (report 458.4). A filename stamp is the
       capture's own; an mtime is whatever last wrote the file, so a corpus copied without `-p` dates
       every pre-fix night to today. A file this tool could not date at all is counted by name rather
       than dropped, because `day === null` leaves it out of the since-fix population silently. */
    const cap = captureDay(path);
    const sinceFix = cap.day !== null && cap.day >= SEED_FIX_DAY;
    if (cap.source === 'mtime') datedByMtime++;
    else if (cap.day === null) undated++;
    if (cap.day === null) boundariesUndated += b;

    checked++;
    sessions += S;
    examined += ex;
    intervals += fileIntervals;
    seamRows += sc.seamRows;
    stepsRead += sc.stepsRead;
    stepFieldUnreadable += sc.stepFieldUnreadable;
    boundaries += b;
    boundariesExamined += bExamined;
    if (sinceFix) {
      filesSinceFix++;
      boundariesSinceFix += b;
      boundariesExaminedSinceFix += bExamined;
      if (cap.source === 'mtime') boundariesSinceFixByMtime += b;
    }
    malformed += sc.malformed;
    if (sm > 0 || sc.seamRows > 0) filesWithSeam++;
    if (sc.maxStepMs !== null && (maxStepMs === null || sc.maxStepMs > maxStepMs)) {
      maxStepMs = sc.maxStepMs;
      maxStepKind = kind;
      maxStepAt = sc.maxStepAt;
    }

    const k = byKind.get(kind) ?? newKind();
    k.files++;
    k.sessions += S;
    k.seams += sc.seamRows;
    k.examined += ex;
    k.intervals += fileIntervals;
    k.boundaries += b;
    k.boundariesExamined += bExamined;
    if (sc.maxStepMs !== null && (k.maxStepMs === null || sc.maxStepMs > k.maxStepMs)) k.maxStepMs = sc.maxStepMs;
    if (sinceFix) {
      k.filesSinceFix++;
      k.boundariesSinceFix += b;
      k.boundariesExaminedSinceFix += bExamined;
    }
    byKind.set(kind, k);
  }

  const unexamined = boundaries - boundariesExamined;
  const unexaminedSinceFix = boundariesSinceFix - boundariesExaminedSinceFix;

  /* ── THE STREAMS THAT CARRY NO SIDECAR (report 458.1) ──────────────────────────────────────────
     The census above walks sidecars, so a stream the writer never gave one was absent from every
     count, and "330 found, 321 measured, 9 excluded" read as a complete census of the question.
     A kind that any sidecar in this corpus carries is DEMONSTRABLY seam-fed, by its own writer's
     output (`SEAM_FED_WRITERS` in capture-host/writers.py names the ten entry points, and
     `capture-host/tests/test_seam_sidecar.py` holds that set to the feed). A stream of such a kind
     with no sidecar beside it therefore holds boundaries that reached no examined population here.
     ∅ — this tool cannot tell that stream from a Polar Sensor Logger export, which never had a
     sidecar to lose, so the gap holds a PASS to UNKNOWN and names the kinds rather than counting a
     failure. The by-kind split below is what a later unit establishes provenance over. */
  /* 🔴 A SIDECAR THAT JUDGED NOTHING ANNOTATES NOTHING (Shrike report 681 F1). The set used to take
     the companion of every sidecar found, so a sidecar with no session marked its stream covered,
     and two streams read `streamsUnannotated 0` and PASS beside one sidecar that decided nothing.
     A stream joins the set only through a sidecar that read at least one session. */
  const annotated = new Set();
  for (const f of files) {
    const c = companionOf(f);
    if (c && judged.has(f)) annotated.add(c);
  }
  const fed = seamFedTags(writersPy);
  const fedKinds = new Set(fed.tags);
  const uncoveredByKind = new Map();
  /* THE GAP SPLITS BY LAYOUT, and only one part of it is owed a sidecar. `uncoveredFedOwed` holds
     the verdict below. A foreign export is counted beside it and excluded by name. */
  const uncoveredFedLayout = { host: 0, foreign: 0, unknown: 0 };
  const uncoveredFedOwedByKind = new Map();
  let streamsAnnotated = 0;
  for (const st of streams) {
    if (annotated.has(st)) {
      streamsAnnotated++;
      continue;
    }
    const k = (basename(st).match(/_([A-Z0-9]+)\.txt$/) || [])[1] ?? 'unknown';
    uncoveredByKind.set(k, (uncoveredByKind.get(k) ?? 0) + 1);
    if (!fedKinds.has(k)) continue;
    const lay = streamLayout(st);
    uncoveredFedLayout[lay]++;
    if (lay !== 'foreign') uncoveredFedOwedByKind.set(k, (uncoveredFedOwedByKind.get(k) ?? 0) + 1);
  }
  const streamsUnannotated = streams.length - streamsAnnotated;
  const uncoveredFed = [...uncoveredByKind].filter(([k]) => fedKinds.has(k)).sort();
  const uncoveredOther = [...uncoveredByKind].filter(([k]) => !fedKinds.has(k)).sort();
  const uncoveredFedCount = uncoveredFed.reduce((a, [, n]) => a + n, 0);
  const uncoveredFedOwed = uncoveredFedLayout.host + uncoveredFedLayout.unknown;
  const uncoveredFedOwedList = [...uncoveredFedOwedByKind].sort();
  /* A SIDECAR OF A KIND THE DECLARED SET DOES NOT HOLD proves the set short, not the file wrong. */
  const sidecarKindsUndeclared = [...new Set(files.map(kindOf))].filter((k) => !fedKinds.has(k)).sort();

  const lines = [];
  lines.push(`▸ seam sidecars: ${files.length} found, ${checked} measured, ${excluded.length} excluded ` + `(${unplaceable} of them unplaceable against their stream)`);
  lines.push(
    `  capture streams: ${streams.length} walked · ${streamsAnnotated} carry a sidecar · ${streamsUnannotated} carry none, ` +
      (uncoveredFedCount
        ? `${uncoveredFedCount} of them of a kind this corpus proves seam-fed (${uncoveredFed.map(([k, n]) => `${n} ${k}`).join(' · ')})`
        : 'none of them of a kind this corpus proves seam-fed')
  );
  if (uncoveredOther.length) lines.push(`  ⊘ outside this question: ${uncoveredOther.map(([k, n]) => `${n} ${k}`).join(' · ')} stream(s), of kinds no sidecar here covers`);
  if (uncoveredFedCount)
    lines.push(
      `  provenance of those ${uncoveredFedCount} seam-fed stream(s): ${uncoveredFedLayout.host} host-written (a contiguous 14-digit stamp) · ` +
        `${uncoveredFedLayout.foreign} foreign Polar Sensor Logger export(s) (an underscore-separated stamp, so no sidecar was ever owed) · ` +
        `${uncoveredFedLayout.unknown} of neither layout`
    );
  for (const [kind, k] of [...byKind].sort()) {
    const un = k.boundaries - k.boundariesExamined;
    lines.push(
      `  ${kind.padEnd(8)} files ${String(k.files).padStart(4)} · sessions ${String(k.sessions).padStart(5)} ` +
        `· examined ${String(k.examined).padStart(10)} of ${String(k.intervals).padStart(10)} interval(s) · seam rows ${String(k.seams).padStart(4)} ` +
        `· boundaries ${String(k.boundaries).padStart(5)}, ${un} outside any examined population` +
        ` · since ${SEED_FIX_DAY}: ${k.boundariesSinceFix - k.boundariesExaminedSinceFix} of ` +
        `${k.boundariesSinceFix} outside, over ${k.filesSinceFix} file(s)` +
        (k.unplaceable ? ` · ⊘ ${k.unplaceable} excluded, unplaceable` : '')
    );
  }
  if (checked > 0) {
    // §∅: with no seam row anywhere, there is no maximum — reporting 0 would read as a measured
    // 0 ms step, which is the opposite claim. Say that nothing was found instead.
    lines.push(
      stepsRead === 0
        ? `  ${checked} measured file(s) carry no readable device step, so there is no largest step to report` +
            (seamRows === 0 ? ' (no seam row at all)' : ` (${seamRows} seam row(s), ${stepFieldUnreadable} of them with an unreadable step field)`)
        : `  ${filesWithSeam} of ${checked} measured file(s) carry at least one seam row; ` +
            `the largest device step reads ${maxStepMs.toFixed(3)} ms` +
            (maxStepKind ? ` on a ${maxStepKind} stream` : '') +
            (maxStepAt ? ` at ${String(maxStepAt).slice(0, 10)}` : '') +
            (stepFieldUnreadable ? ` · ${stepFieldUnreadable} seam row(s) carry no readable step` : '') +
            ' — a diagnostic, outside the criterion, which binds on boundary counts alone'
    );
  }
  if (datedByMtime > 0)
    lines.push(
      `  ⚠ dating: ${datedByMtime} measured file(s) carry no 14-digit stamp, so a MUTABLE mtime dates them · ${boundariesSinceFixByMtime} of their boundary interval(s) sit in the criterion population`
    );
  if (undated > 0) lines.push(`  ⚠ dating: ${undated} measured file(s) carry no date at all, so ${boundariesUndated} boundary interval(s) sit outside every dated population`);
  for (const r of rootStates.filter((x) => x.state !== 'read')) {
    lines.push(`  ⚠ root ${r.root} reads ${r.state}: ${r.reason}`);
  }
  if (pathsDeduped > 0)
    lines.push(`  ⚠ roots: ${pathsDeduped} found path(s) arrived twice under ${rootStates.length} named root(s), so one tree was named more than once and each figure counts it once`);
  if (malformed > 0) lines.push(`  ⚠ ${malformed} malformed line(s) across the measured files`);
  for (const e of excluded.slice(0, 6)) lines.push(`  ⊘ ${e.kind}: ${e.reason}`);
  if (excluded.length > 6) lines.push(`  ⊘ … and ${excluded.length - 6} more excluded`);

  // The criterion binds on the nights recorded since the seed fix, because captured bytes are
  // immutable and no re-run repairs an earlier file. A corpus holding no such night has not been
  // examined for the question asked, which is NOT_RUN, never a pass over an empty population.
  // A FAIL survives an incomplete walk, because one boundary outside every examined population is a
  // positive finding whatever else went unread. A PASS does not: no counterexample over a population
  // the tool could not enumerate is UNKNOWN, never a pass.
  /* EVERY BLINDNESS THAT HOLDS A PASS, NAMED IN ONE LIST. An unread root was the only one of these
     the status read; the stream with no sidecar and the mtime-dated night are the same shape — no
     counterexample over a population the tool could not establish, which is UNKNOWN (reports 458.1
     and 458.4). A FAIL still outranks them, because one boundary outside every examined population
     is a positive finding whatever else went unread. */
  const blind = [];
  if (rootsUnread > 0) blind.push(`${rootsUnread} of ${rootStates.length} named root(s) could not be walked in full`);
  if (fed.reason) blind.push(fed.reason);
  if (sidecarKindsUndeclared.length) blind.push(`${sidecarKindsUndeclared.length} sidecar kind(s) sit outside the declared seam-fed set, so the set is short: ${sidecarKindsUndeclared.join(' · ')}`);
  /* ONLY THE OWED PART HOLDS THE PASS. The foreign export is named in the same sentence, so a
     reader of the reason sees the whole population the split came from. */
  if (uncoveredFedOwed > 0)
    blind.push(
      `${uncoveredFedOwed} capture stream(s) of a kind this corpus proves seam-fed carry no sidecar and could be owed one ` +
        `(${uncoveredFedLayout.host} host-written · ${uncoveredFedLayout.unknown} of neither layout; ` +
        `${uncoveredFedLayout.foreign} foreign export(s) excluded by name): ${uncoveredFedOwedList.map(([k, n]) => `${n} ${k}`).join(' · ')}`
    );
  if (boundariesSinceFixByMtime > 0)
    blind.push(`${boundariesSinceFixByMtime} boundary interval(s) sit in the criterion population on a mutable mtime date, over ${datedByMtime} file(s) carrying no 14-digit stamp`);
  if (boundariesUndated > 0) blind.push(`${boundariesUndated} boundary interval(s) sit on ${undated} file(s) this tool could not date at all`);

  const status = checked === 0 ? 'NOT_RUN' : boundariesSinceFix === 0 ? 'NOT_RUN' : unexaminedSinceFix > 0 ? 'FAIL' : blind.length > 0 ? 'UNKNOWN' : 'PASS';
  const reason =
    checked === 0
      ? `no seam sidecar could be placed against its companion stream over ${files.length} found under ${rootStates.length} named root(s), so nothing was examined (${unplaceable} unplaceable, ${excluded.length - unplaceable} excluded for another reason, ${rootsUnread} root(s) unread, ${rootsEmpty} root(s) holding no file at all, ${streamsUnannotated} of ${streams.length} capture stream(s) carrying no sidecar)`
      : boundariesSinceFix === 0
        ? `no night recorded on or after ${SEED_FIX_DAY} carries a reconnect boundary, so the question has no population here — ${boundaries} earlier boundary interval(s) were read for context only`
        : unexaminedSinceFix > 0
          ? `${unexaminedSinceFix} reconnect boundary interval(s) of ${boundariesSinceFix} recorded since ${SEED_FIX_DAY} lie outside every examined population, so the emission is not proven on those nights`
          : blind.length > 0
            ? `every boundary recorded since ${SEED_FIX_DAY} reached an examined population, but the population examined is not the population named: ${blind.join(' · ')}`
            : null;

  const v = makeVerdict({
    gate: 'seam-sidecar-yield',
    status,
    population: { checked, eligible: files.length, excluded: excluded.length },
    criterion: {
      name: 'reconnect_boundaries_outside_any_examined_population',
      threshold: 0,
      unit: 'boundaries',
      direction: 'lte'
    },
    // §🧾: NOT_RUN examined nothing, so it must carry `result: null` — a count beside that status
    // would read as a measurement of a population the tool never had. The prose lines above still
    // report every figure, and the reason below names the ones that decide the status.
    result:
      status === 'NOT_RUN'
        ? null
        : {
            files: files.length,
            measured: checked,
            sessions,
            examined,
            intervals,
            streams: streams.length,
            streamsAnnotated,
            streamsUnannotated,
            streamsUnannotatedSeamFedKind: uncoveredFedCount,
            streamsUnannotatedSeamFedOwed: uncoveredFedOwed,
            streamsUnannotatedSeamFedByLayout: { ...uncoveredFedLayout },
            streamsUnannotatedSeamFedOwedByKind: Object.fromEntries(uncoveredFedOwedList),
            streamsUnannotatedByKind: Object.fromEntries(uncoveredFed),
            streamsOutsideQuestionByKind: Object.fromEntries(uncoveredOther),
            seamFedTags: fed.tags,
            seamFedTagSource: fed.source,
            seamFedWritersDeclared: fed.writers.length,
            seamFedWritersWithNoTag: fed.undeclaredWriters,
            sidecarKindsUndeclared,
            seamRows,
            stepsRead,
            stepFieldUnreadable,
            filesWithSeam,
            boundaries,
            boundariesExamined,
            unexaminedBoundaries: unexamined,
            seedFixDay: SEED_FIX_DAY,
            filesSinceFix,
            boundariesSinceFix,
            boundariesExaminedSinceFix,
            unexaminedBoundariesSinceFix: unexaminedSinceFix,
            unplaceableFiles: unplaceable,
            datedByMtime,
            boundariesSinceFixByMtime,
            undated,
            boundariesUndated,
            /* `maxStepMs` is a DIAGNOSTIC: the criterion binds on boundary counts alone, and this
               field decides nothing (report 458.2, Clock Contract §🔒.7 on `ppm` and `maxStepMs`). */
            maxStepJudged: false,
            maxStepMs: stepsRead > 0 ? maxStepMs : null,
            maxStepKind: stepsRead > 0 ? maxStepKind : null,
            maxStepReason:
              stepsRead > 0
                ? null
                : `no measured file carries a READABLE device step over ${checked} file(s), ${seamRows} seam row(s) and ${examined} examined interval(s)` +
                  (stepFieldUnreadable > 0 ? ` — ${stepFieldUnreadable} seam row(s) carry an unreadable step field` : ' — no seam row at all') +
                  ', so a largest step has no population and this is not a measured 0 ms',
            boundMsDefault: BOUND_DEFAULT_MS,
            rootsNamed: rootStates.length,
            rootsUnread,
            rootsEmpty,
            pathsDeduped,
            byKind: Object.fromEntries([...byKind].sort())
          },
    evidence: ['tools/seam-sidecar-yield.mjs', 'capture-host/writers.py'],
    reason,
    tool: 'tools/seam-sidecar-yield.mjs'
  });

  return { lines, verdict: v, status };
}

/* ── selftest ────────────────────────────────────────────────────────────────────────────────── */

/** `# stream` + `phone_ts` header, then `rows` sample rows. */
function plantStream(dir, base, rows) {
  const body = [`# stream=${base}`, 'phone_ts;sensor_ts;value'];
  for (let i = 0; i < rows; i++) body.push(`2026-10-01 00:00:0${i % 10};${i * 1000000};${i}`);
  writeFileSync(join(dir, `${base}.txt`), `${body.join('\n')}\n`);
}

/** A sidecar whose `# final` lines carry `examined` in total across `finals.length` sessions. */
function plantSidecar(dir, base, finals, seamRows = []) {
  const body = [`# stream=${base} bound_ms=${BOUND_DEFAULT_MS}`, 'phone_ts;sensor_ts;step_ms;a;b;c;d'];
  for (const r of seamRows) body.push(r);
  for (const f of finals) body.push(`# final seams=${f.seams} examined=${f.examined}`);
  writeFileSync(join(dir, `${base}SEAMS.txt`), `${body.join('\n')}\n`);
}

/** One directory holding one stream and its sidecar, which is one population to place. */
function plantPair(root, name, base, rows, finals, seamRows = []) {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  plantStream(dir, base, rows);
  plantSidecar(dir, base, finals, seamRows);
  return dir;
}

function selftest() {
  let pass = 0;
  let fail = 0;
  const eq = (what, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (ok) pass++;
    else fail++;
    console.log(`  ${ok ? '✓' : '✗'} ${what}  got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
  };
  const root = mkdtempSync(join(tmpdir(), 'seam-sidecar-yield-'));
  try {
    /* Every plant below carries 12 lines over 2 header lines, so `samples` is 10 and a stream
       scanned by S sessions holds 10 - 1 = 9 intervals with no boundary skipped. */

    /* A · every boundary examined, on a night after the seed fix. */
    const a = plantPair(root, 'a', 'plant20261001120000_ECG', 10, [
      { seams: 0, examined: 5 },
      { seams: 0, examined: 4 }
    ]);
    const ra = census([a]).verdict;
    eq('every boundary examined reads PASS', ra.status, 'PASS');
    eq('…over one measured file and one boundary', [ra.result.measured, ra.result.boundaries], [1, 1]);
    eq('…with no boundary outside the examined population', ra.result.unexaminedBoundariesSinceFix, 0);
    eq('…and no reason, because nothing failed', ra.reason, null);
    eq('…§∅: no seam row means NO maximum step, not a 0 ms one', ra.result.maxStepMs, null);
    eq('…and the absent maximum says so by name', typeof ra.result.maxStepReason, 'string');
    eq('…the kind comes from the sidecar name', Object.keys(ra.result.byKind), ['ECG']);
    eq('…and the date comes from the filename stamp, never an mtime', ra.result.datedByMtime, 0);

    /* B · the same stream with the boundary interval skipped: examined = samples - S. */
    const b = plantPair(root, 'b', 'plant20261001130000_ECG', 10, [
      { seams: 0, examined: 4 },
      { seams: 0, examined: 4 }
    ]);
    const rb = census([b]).verdict;
    eq('a skipped boundary reads FAIL', rb.status, 'FAIL');
    eq('…and is counted, not described', rb.result.unexaminedBoundariesSinceFix, 1);
    eq('…and a non-PASS carries a reason', typeof rb.reason, 'string');

    /* C · more intervals examined than the stream holds: the two count no shared population. */
    const c = plantPair(root, 'c', 'plant20261001140000_HR', 10, [
      { seams: 0, examined: 9 },
      { seams: 0, examined: 9 }
    ]);
    const rc = census([c]);
    eq('an unplaceable file is excluded, never clamped', rc.verdict.population.excluded, 1);
    eq('…so nothing was measured, which is NOT_RUN over a null result', [rc.verdict.status, rc.verdict.result], ['NOT_RUN', null]);
    eq('…and the reason counts it', rc.verdict.reason.includes('1 unplaceable'), true);
    eq(
      '…while the prose still reports the kind',
      rc.lines.some((l) => l.includes('HR') && l.includes('unplaceable')),
      true
    );

    /* D · a night BEFORE the seed fix: read for context, outside the criterion's population. */
    const d = plantPair(root, 'd', 'plant20260801120000_PPG', 10, [
      { seams: 0, examined: 4 },
      { seams: 0, examined: 4 }
    ]);
    const rd = census([d]);
    eq('a pre-fix night alone leaves the question no population', [rd.verdict.status, rd.verdict.result], ['NOT_RUN', null]);
    eq('…and its boundary is named as context, never as a result', rd.verdict.reason.includes('1 earlier boundary interval(s)'), true);
    eq(
      '…while the prose places the file',
      rd.lines.some((l) => l.includes('1 measured')),
      true
    );

    /* E · a sidecar with no companion stream: nothing to place it against. */
    const e = join(root, 'e');
    mkdirSync(e, { recursive: true });
    plantSidecar(e, 'plant20261001150000_PPI', [{ seams: 0, examined: 9 }]);
    const re = census([e]).verdict;
    eq('a sidecar with no stream is excluded', [re.status, re.population.excluded], ['NOT_RUN', 1]);

    /* F · a seam row, which is where the largest device step comes from. */
    const f = plantPair(
      root,
      'f',
      'plant20261002120000_PPG',
      10,
      [
        { seams: 1, examined: 5 },
        { seams: 0, examined: 4 }
      ],
      ['2026-10-02 01:02:03;700000000;1234.5;a;b;c;d']
    );
    const rf = census([f]).verdict;
    eq('a seam row is counted and its step read', [rf.result.seamRows, rf.result.maxStepMs], [1, 1234.5]);
    eq('…on the kind that carried it', rf.result.maxStepKind, 'PPG');
    eq('…and a seam row is no failure by itself', rf.status, 'PASS');

    /* G · a sidecar that judged nothing: no `# final` line at all. */
    const g = plantPair(root, 'g', 'plant20261001160000_ECG', 10, []);
    const rg = census([g]).verdict;
    eq('a sidecar with no session line is excluded', [rg.status, rg.population.excluded], ['NOT_RUN', 1]);
    /* G2 · Shrike report 681 F1: beside a sound pair, a sidecar that judged nothing leaves its stream
       in the gap instead of marking it covered. */
    const g2 = plantPair(root, 'g2', 'plant20261001170000_ECG', 10, [
      { seams: 0, examined: 5 },
      { seams: 0, examined: 4 }
    ]);
    plantStream(g2, 'Polar_H10_0C301E3F_20261001180000_ECG', 10);
    plantSidecar(g2, 'Polar_H10_0C301E3F_20261001180000_ECG', []);
    const rg2 = census([g2]).verdict;
    eq(
      'a sidecar with no session does not annotate its stream, so the census cannot PASS',
      [rg2.result.streams, rg2.result.streamsUnannotated, rg2.result.streamsUnannotatedSeamFedOwed, rg2.status],
      [2, 1, 1, 'UNKNOWN']
    );

    /* H · no 14-digit stamp in the name, so the date falls back to a MUTABLE mtime. */
    const h = plantPair(root, 'h', 'unstamped_ECG', 10, [
      { seams: 0, examined: 5 },
      { seams: 0, examined: 4 }
    ]);
    const rh = census([h]).verdict;
    eq('a name with no stamp is dated by mtime, and the count says so', rh.result.datedByMtime, 1);

    /* I · the whole plant at once: the arithmetic adds over roots. */
    const ri = census([a, b, c, d, e, f, g, h]).verdict;
    eq('one skipped boundary anywhere since the fix reads FAIL', ri.status, 'FAIL');
    eq('…over the files that could be placed', [ri.result.files, ri.result.measured], [8, 5]);
    eq('…and the unplaceable and excluded counts travel', [ri.result.unplaceableFiles, ri.population.excluded], [1, 3]);

    /* K · a root that does not exist is NAMED, and a clean count beside it is not a pass. */
    const rk = census([a, join(root, 'no-such-root')]);
    eq('an absent root cannot read PASS', rk.verdict.status, 'UNKNOWN');
    eq('…and is counted', [rk.verdict.result.rootsNamed, rk.verdict.result.rootsUnread], [2, 1]);
    eq(
      '…and named in the prose',
      rk.lines.some((l) => l.includes('reads absent')),
      true
    );
    eq('…while the boundary it did place is still clean', rk.verdict.result.unexaminedBoundariesSinceFix, 0);

    /* L · a tree `find` cannot walk in full keeps its rows and says the walk was partial. */
    const unreadable = join(b, 'unreadable');
    mkdirSync(unreadable, { recursive: true });
    chmodSync(unreadable, 0);
    let rl;
    try {
      rl = census([b]);
    } finally {
      chmodSync(unreadable, 0o755);
    }
    eq('a partial walk keeps the rows it did reach', rl.verdict.result.measured, 1);
    eq('…so a real finding survives it', rl.verdict.status, 'FAIL');
    eq(
      '…and the partial walk is named',
      rl.lines.some((l) => l.includes('reads partial')),
      true
    );

    /* J · no root at all examines nothing, which is never a pass. */
    const rj = census([]).verdict;
    eq('a census of no tree is NOT_RUN over a null result', [rj.status, rj.result], ['NOT_RUN', null]);
    eq('…and the population it examined is 0 of 0', [rj.population.checked, rj.population.eligible], [0, 0]);
    eq('…and says why', typeof rj.reason, 'string');

    /* M · a capture stream with NO sidecar beside it (report 458.1). The sidecar census cannot see
       it, so the walk reads the streams as well and the gap holds the verdict. */
    const m = plantPair(root, 'm', 'plant20261004120000_ECG', 10, [
      { seams: 0, examined: 5 },
      { seams: 0, examined: 4 }
    ]);
    plantStream(m, 'plant20261005120000_ECG', 10);
    const rm = census([m]);
    eq('a stream carrying no sidecar is walked and counted', [rm.verdict.result.streams, rm.verdict.result.streamsUnannotated], [2, 1]);
    eq('…under the kind this corpus proves seam-fed', rm.verdict.result.streamsUnannotatedByKind, { ECG: 1 });
    eq('…so a clean boundary count cannot read PASS', rm.verdict.status, 'UNKNOWN');
    eq('…and the reason names the gap', String(rm.verdict.reason).includes('could be owed one'), true);
    eq(
      '…and the prose carries the stream census',
      rm.lines.some((l) => l.includes('capture streams: 2 walked')),
      true
    );
    eq('CONTROL · the same arithmetic with every stream annotated reads PASS', [census([a]).verdict.status, census([a]).verdict.result.streamsUnannotated], ['PASS', 0]);

    /* M3 · THE LAYOUT SPLITS THE GAP (residue
       `2026-12-08-the-seam-sidecar-covers-two-percent-of-the-capture-streams`). A foreign Polar
       Sensor Logger export never had a sidecar to lose, so it leaves the question. A host-written
       stream with no sidecar stays inside it and keeps holding the verdict. */
    eq('a contiguous stamp reads host-written', streamLayout('/x/Polar_H10_0C301E3F_20260617010616_ECG.txt'), 'host');
    eq('an underscore-separated stamp reads foreign', streamLayout('/x/Polar_H10_0C301E3F_20260617_010616_ECG.txt'), 'foreign');
    eq('a name of neither layout reads unknown', streamLayout('/x/ECG.txt'), 'unknown');
    const m3 = plantPair(root, 'm3', 'plant20261007120000_ECG', 10, [
      { seams: 0, examined: 5 },
      { seams: 0, examined: 4 }
    ]);
    plantStream(m3, 'Polar_H10_0C301E3F_20261007_120000_ECG', 10);
    const rm3 = census([m3]);
    eq('a foreign export with no sidecar is counted by layout', rm3.verdict.result.streamsUnannotatedSeamFedByLayout, { host: 0, foreign: 1, unknown: 0 });
    eq('…and no stream is owed a sidecar there', rm3.verdict.result.streamsUnannotatedSeamFedOwed, 0);
    eq('…so the gap no longer holds the verdict', rm3.verdict.status, 'PASS');
    eq(
      '…and the prose names the provenance',
      rm3.lines.some((l) => l.includes('1 foreign Polar Sensor Logger export(s)')),
      true
    );
    const m4 = plantPair(root, 'm4', 'plant20261008120000_ECG', 10, [
      { seams: 0, examined: 5 },
      { seams: 0, examined: 4 }
    ]);
    plantStream(m4, 'Polar_H10_0C301E3F_20261008120000_ECG', 10);
    const rm4 = census([m4]);
    eq('a host-written stream with no sidecar is owed one', [rm4.verdict.result.streamsUnannotatedSeamFedOwed, rm4.verdict.result.streamsUnannotatedSeamFedByLayout.host], [1, 1]);
    eq('…so it still holds the verdict', rm4.verdict.status, 'UNKNOWN');
    eq('…and the reason names the layout split', String(rm4.verdict.reason).includes('host-written'), true);
    eq('…and names the kind it is owed for', rm4.verdict.result.streamsUnannotatedSeamFedOwedByKind, { ECG: 1 });
    const m5 = plantPair(root, 'm5', 'plant20261009120000_ECG', 10, [
      { seams: 0, examined: 5 },
      { seams: 0, examined: 4 }
    ]);
    plantStream(m5, 'nostamp_ECG', 10);
    const rm5 = census([m5]);
    eq('a fed stream of neither layout is owed one as well', rm5.verdict.result.streamsUnannotatedSeamFedByLayout, { host: 0, foreign: 0, unknown: 1 });
    eq('…so an unread layout keeps holding the verdict', [rm5.verdict.result.streamsUnannotatedSeamFedOwed, rm5.verdict.status], [1, 'UNKNOWN']);

    /* M2 · a stream of a kind no sidecar here covers. `writers.py` says a stream absent from the
       sidecar map gets none, so this one is named and left outside the question. */
    const m2 = plantPair(root, 'm2', 'plant20261006120000_ECG', 10, [
      { seams: 0, examined: 5 },
      { seams: 0, examined: 4 }
    ]);
    plantStream(m2, 'plant20261006120000_LINK', 10);
    const rm2 = census([m2]);
    eq('a stream of an uncovered kind sits outside the question', rm2.verdict.result.streamsOutsideQuestionByKind, { LINK: 1 });
    eq('…and does not hold the verdict', rm2.verdict.status, 'PASS');
    eq(
      '…while the prose still names it',
      rm2.lines.some((l) => l.includes('outside this question') && l.includes('LINK')),
      true
    );

    /* N · a seam row whose step field is EMPTY (report 458.2). `Number('')` is 0, so this row used
       to publish "the largest device step reads 0.000 ms" over a step nobody measured. */
    const n = plantPair(
      root,
      'n',
      'plant20261007120000_PPG',
      10,
      [
        { seams: 1, examined: 5 },
        { seams: 0, examined: 4 }
      ],
      ['2026-10-07 01:02:03;700000000;;a;b;c;d']
    );
    const rn = census([n]);
    eq('§∅: an EMPTY step field is no 0 ms step', [rn.verdict.result.seamRows, rn.verdict.result.maxStepMs], [1, null]);
    eq('…and the unreadable field is counted by name', [rn.verdict.result.stepsRead, rn.verdict.result.stepFieldUnreadable], [0, 1]);
    eq(
      '…so the prose refuses the magnitude',
      rn.lines.some((l) => l.includes('no readable device step')),
      true
    );
    eq(
      '…and no line claims a 0.000 ms step',
      rn.lines.some((l) => l.includes('0.000 ms')),
      false
    );
    const n2 = plantPair(
      root,
      'n2',
      'plant20261008120000_PPG',
      10,
      [
        { seams: 1, examined: 5 },
        { seams: 0, examined: 4 }
      ],
      ['2026-10-08 01:02:03;700000000;not-a-number;a;b;c;d']
    );
    eq('an unparseable step field is counted, never dropped', census([n2]).verdict.result.stepFieldUnreadable, 1);
    /* N3 · §∅'s twin: a seam row whose step READS 0.000 ms is a MEASURED zero, and it carries its
       own instant. A maximum that starts at 0 instead of `null` publishes the same magnitude with no
       instant beside it, which is why the initial value is `null`. */
    const n3 = plantPair(
      root,
      'n3',
      'plant20261010120000_PPG',
      10,
      [
        { seams: 1, examined: 5 },
        { seams: 0, examined: 4 }
      ],
      ['2026-10-10 01:02:03;700000000;0.0;a;b;c;d']
    );
    const rn3 = census([n3]);
    eq('a step that READS 0 ms is measured, not absent', [rn3.verdict.result.stepsRead, rn3.verdict.result.maxStepMs], [1, 0]);
    eq(
      '…and it carries the instant it was read at',
      rn3.lines.some((l) => l.includes('0.000 ms') && l.includes('at 2026-10-10')),
      true
    );

    const rfl = census([f]);
    eq('CONTROL · a readable step still reports its magnitude', rfl.verdict.result.maxStepMs, 1234.5);
    eq('…and the step says it decides nothing', rfl.verdict.result.maxStepJudged, false);
    eq(
      '…in the prose as well as the verdict',
      rfl.lines.some((l) => l.includes('outside the criterion')),
      true
    );

    /* O · `examined` carries the intervals its stream holds (report 458.3). */
    const ro = census([a]);
    eq('`examined` travels with the intervals the stream holds', [ro.verdict.result.examined, ro.verdict.result.intervals], [9, 9]);
    eq('…per kind as well', ro.verdict.result.byKind.ECG.intervals, 9);
    eq(
      '…and the prose prints the denominator beside it',
      ro.lines.some((l) => /examined\s+9 of\s+9 interval\(s\)/.test(l)),
      true
    );

    /* P · the dating basis decides the criterion population (report 458.4). */
    const rp = census([h]);
    eq('an mtime-dated night in the criterion population cannot read PASS', rp.verdict.status, 'UNKNOWN');
    eq('…and the boundaries resting on that date are counted', rp.verdict.result.boundariesSinceFixByMtime, 1);
    eq(
      '…and the prose names the basis',
      rp.lines.some((l) => l.includes('MUTABLE mtime')),
      true
    );
    eq('CONTROL · a stamped night reads PASS over the same arithmetic', census([a]).verdict.status, 'PASS');

    /* R · the seam-fed tags come from the writer's own tuple, never from the sidecars on hand. */
    const fedR = seamFedTags();
    eq('the seam-fed stream tags are read from writers.py', fedR.source, 'writers.py');
    eq('…and every writer that tuple names carries a tag here', fedR.undeclaredWriters, []);
    eq('…the headband among them, whose file reads _RAW.txt and never _MUSE.txt', fedR.tags.includes('RAW'), true);
    eq('…over the ten writers the tuple declares', fedR.writers.length, 10);

    /* R2 · a stream of a DECLARED kind whose sidecar is absent EVERYWHERE is the gap a set derived
       from the sample cannot see — nothing in this plant carries a GYRO sidecar. */
    const r2 = plantPair(root, 'r2', 'plant20261009120000_ECG', 10, [
      { seams: 0, examined: 5 },
      { seams: 0, examined: 4 }
    ]);
    plantStream(r2, 'plant20261009120000_GYRO', 10);
    const rr2 = census([r2]);
    eq('a declared kind with no sidecar anywhere counts as a gap', rr2.verdict.result.streamsUnannotatedByKind, { GYRO: 1 });
    eq('…and holds the verdict', rr2.verdict.status, 'UNKNOWN');

    /* R3 · a writer added to the tuple with no tag here is NAMED, never read as outside. */
    const fakeDir = join(root, 'fake-checkout');
    mkdirSync(fakeDir, { recursive: true });
    const fake = join(fakeDir, 'writers.py');
    writeFileSync(fake, 'SEAM_FED_WRITERS = (\n    "write_ecg",\n    "write_newstream",\n)\n');
    eq('a seam-fed writer with no stream tag is named', seamFedTags(fake).undeclaredWriters, ['write_newstream']);
    const rr3 = census([a], fake);
    eq('…and holds a clean boundary count to UNKNOWN', rr3.verdict.status, 'UNKNOWN');
    eq('…with the reason naming the writer', String(rr3.verdict.reason).includes('write_newstream'), true);
    eq('CONTROL · the real tuple leaves that reason absent', census([a]).verdict.status, 'PASS');

    /* S · A SYMLINKED ROOT IS WALKED. `find` under its default `-P` treats a symlinked start point
       as a plain file and exits 0 over nothing, which read as a corpus holding no stream. Two of
       this rig's corpus roots are symlinks. The plant names the link and must read the tree. */
    const sLink = join(root, 'link-to-a');
    symlinkSync(a, sLink);
    const rs = census([sLink]);
    eq('a symlinked root is walked, never read as empty', [rs.verdict.result.files, rs.verdict.status], [census([a]).verdict.result.files, 'PASS']);
    eq('…and the figures match the tree the link names', rs.verdict.result.measured, census([a]).verdict.result.measured);
    eq(
      '…so no line calls that root empty',
      rs.lines.some((l) => l.includes('reads empty')),
      false
    );

    /* S2 · ONE TREE NAMED TWICE COUNTS ONCE. `-L` above is also how a caller doubles a figure: the
       link and its target are two paths over one tree. A lexical compare cannot see that. */
    const rs2 = census([a, sLink]);
    eq('one tree named twice reads the figures of one tree', [rs2.verdict.result.files, rs2.verdict.result.measured], [census([a]).verdict.result.files, census([a]).verdict.result.measured]);
    eq('…and the duplicate arrivals are counted', rs2.verdict.result.pathsDeduped > 0, true);
    eq(
      '…and named in the prose',
      rs2.lines.some((l) => l.includes('arrived twice')),
      true
    );
    eq('…while the clean verdict survives the dedupe', rs2.verdict.status, 'PASS');

    /* S3 · A PARENT AND ITS CHILD are the same overlap through a different path. */
    const rs3 = census([root, a]);
    eq('a child named beside its parent adds no second count', rs3.verdict.result.pathsDeduped > 0, true);

    /* S4 · AN EMPTY ROOT IS NAMED. The walk read it in full and found nothing, which is a different
       state from a tree it could not reach, and `-L` removed the one cause that confused the two. */
    const emptyDir = join(root, 'empty-root');
    mkdirSync(emptyDir, { recursive: true });
    const rs4 = census([a, emptyDir]);
    eq('a root holding no file reads empty, never read', [rs4.verdict.result.rootsEmpty, rs4.verdict.result.rootsUnread], [1, 0]);
    eq(
      '…and says so in the prose',
      rs4.lines.some((l) => l.includes('reads empty')),
      true
    );
    eq('…and an empty root beside a clean tree holds no PASS back', rs4.verdict.status, 'PASS');

    /* R4 · no writers.py beside the tool: the map answers, and the verdict says which source did. */
    const fedR4 = seamFedTags(join(root, 'no-such-writers.py'));
    eq('an absent writers.py names its fallback', [fedR4.source, typeof fedR4.reason], ['declared-map', 'string']);
    eq('…and the fallback carries every declared tag', fedR4.tags.length, 10);
    eq('…while the verdict refuses to read PASS over it', census([a], join(root, 'no-such-writers.py')).verdict.status, 'UNKNOWN');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  /* THE GUARD, THROUGH THE REAL CLI. A run with no input folder exits 2 as well, so the leg reads the
     message and not the code alone. */
  const odd = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--no-such-flag'], { encoding: 'utf8', timeout: 60000 });
  eq('wiring · the real CLI refuses an unknown flag by name', [odd.status, /unknown flag --no-such-flag/.test(odd.stderr || '')], [2, true]);
  /* `--dir` is read in a loop, and the source scan does not see that form. So this leg gives it. */
  const bare = mkdtempSync(join(tmpdir(), 'seam-sidecar-yield-empty-'));
  try {
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--dir', bare], { encoding: 'utf8', timeout: 60000 });
    eq('wiring · the real CLI accepts --dir and reads the folder', [/unknown flag/.test(r.stderr || ''), /"schema":\s*"tepna\.verdict\/1"/.test(r.stdout || '')], [false, true]);
  } finally {
    rmSync(bare, { recursive: true, force: true });
  }
  console.log(fail === 0 ? `  all ${pass} selftests passed` : `  ${pass} passed, ${fail} failed`);
  return fail === 0 ? 0 : 1;
}

/** The verdict shape over a planted PASS tree: no corpus, no night name, no device. */
function verdictSample() {
  const root = mkdtempSync(join(tmpdir(), 'seam-sidecar-yield-sample-'));
  try {
    const d = plantPair(root, 'sample', 'plant20261001120000_ECG', 10, [
      { seams: 0, examined: 5 },
      { seams: 0, examined: 4 }
    ]);
    return census([d]).verdict;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (isCliEntry(import.meta.url)) {
  refuseUnknownArgvOrExit(
    process.argv.slice(2),
    {
      boolean: ['--json', '--selftest', '--verdict-sample'],
      valued: ['--dir']
    },
    { tool: 'seam-sidecar-yield' }
  );
  const argv = process.argv.slice(2);
  const flag = (n) => argv.includes(n);
  if (flag('--selftest')) process.exit(selftest());
  if (flag('--verdict-sample')) {
    printVerdict(verdictSample(), { json: true });
    process.exit(0);
  }
  const dirs = [];
  for (let i = 0; i < argv.length; i++) if (argv[i] === '--dir') dirs.push(argv[++i]);
  if (dirs.length === 0) {
    console.error('usage: seam-sidecar-yield.mjs --dir <corpus root> [--dir …] [--json]');
    console.error('  no default root: a census of a tree nobody named is a census of nothing');
    process.exit(2);
  }
  const res = census(dirs);
  if (flag('--json')) console.log(JSON.stringify(res.verdict, null, 1));
  else {
    console.log(res.lines.join('\n'));
    printVerdict(res.verdict);
  }
  process.exit(res.status === 'PASS' ? 0 : 1);
}
